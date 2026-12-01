import { HttpQueryError, PluginDefinition, ValidationError } from "apollo-server-core";
import {
  BREAK,
  DefinitionNode,
  DocumentNode,
  FragmentDefinitionNode,
  Kind,
  SelectionSetNode,
  ValidationRule,
  visit
} from "graphql";
import { getVariableValues } from "graphql/execution/values";
import {
  DEFAULT_MAX_ALIASES,
  DEFAULT_MAX_NODES,
  DEFAULT_MAX_QUERY_LINES,
  DEFAULT_MAX_QUERY_VARIABLES_LENGTH,
  DEFAULT_MAX_SAME_NAME_PAIRS,
  DEFAULT_MAX_VALIDATION_ERRORS
} from "../consts";

/** Selection sets and fragment spreads nested deeper than this count as too large. */
const MAX_NESTING = 64;

/** Introspection fields that answer with a list of types or fields. */
const INTROSPECTION_LISTS = new Set(["fields", "interfaces", "possibleTypes", "inputFields"]);

/** Introspection lists nested this deep along one path are refused. */
export const MAX_INTROSPECTION_LISTS_DEPTH = 3;

/**
 * Counts the fields an operation selects. `root` counts the top-level fields (aliases count
 * separately, fragments at the top level are counted through); `total` counts every field
 * with each fragment spread expanded, so a fragment used 100 times counts 100 times;
 * `aliased` counts, expanded in the same way, the fields that carry an alias.
 *
 * Each fragment is counted once and the result reused, so the work is linear in the size of
 * the document however the spreads are nested. Counts stop at `cap`, and nesting deeper than
 * MAX_NESTING counts as `cap`. An unknown fragment or a fragment cycle counts as nothing and
 * is recorded in `problem`.
 */
export class FieldCounter {
  public problem?: string;

  private readonly _fragments = new Map<string, FragmentDefinitionNode>();
  private readonly _root = new Map<string, number>();
  private readonly _total = new Map<string, number>();
  private readonly _aliased = new Map<string, number>();
  private readonly _visiting = new Set<string>();

  constructor(document: DocumentNode, private readonly _cap: number) {
    for (const definition of document.definitions) {
      if (definition.kind === Kind.FRAGMENT_DEFINITION) {
        this._fragments.set(definition.name.value, definition);
      }
    }
  }

  public root(selectionSet: SelectionSetNode, depth = 0): number {
    if (depth > MAX_NESTING) {
      return this._cap;
    }

    let count = 0;
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        count += 1;
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        count += this.root(selection.selectionSet, depth + 1);
      } else {
        count += this._fragment("root", selection.name.value, this._root, (fragment) =>
          this.root(fragment.selectionSet, depth + 1)
        );
      }

      if (count >= this._cap) {
        return this._cap;
      }
    }

    return count;
  }

  public total(selectionSet: SelectionSetNode, depth = 0): number {
    if (depth > MAX_NESTING) {
      return this._cap;
    }

    let count = 0;
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        count += 1;
        if (selection.selectionSet) {
          count += this.total(selection.selectionSet, depth + 1);
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        count += this.total(selection.selectionSet, depth + 1);
      } else {
        count += this._fragment("total", selection.name.value, this._total, (fragment) =>
          this.total(fragment.selectionSet, depth + 1)
        );
      }

      if (count >= this._cap) {
        return this._cap;
      }
    }

    return count;
  }

  /** The fields answered under an alias that differs from their name, fragments expanded. */
  public aliased(selectionSet: SelectionSetNode, depth = 0): number {
    if (depth > MAX_NESTING) {
      return this._cap;
    }

    let count = 0;
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        if (selection.alias && selection.alias.value !== selection.name.value) {
          count += 1;
        }

        if (selection.selectionSet) {
          count += this.aliased(selection.selectionSet, depth + 1);
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        count += this.aliased(selection.selectionSet, depth + 1);
      } else {
        count += this._fragment("aliased", selection.name.value, this._aliased, (fragment) =>
          this.aliased(fragment.selectionSet, depth + 1)
        );
      }

      if (count >= this._cap) {
        return this._cap;
      }
    }

    return count;
  }

  private _fragment(
    kind: string,
    name: string,
    memo: Map<string, number>,
    count: (fragment: FragmentDefinitionNode) => number
  ): number {
    const known = memo.get(name);
    if (known !== undefined) {
      return known;
    }

    const fragment = this._fragments.get(name);
    if (!fragment) {
      this.problem = `Unknown fragment "${name}".`;
      return 0;
    }

    const key = `${kind}:${name}`;
    if (this._visiting.has(key)) {
      this.problem = `Cannot spread fragment "${name}" within itself.`;
      return 0;
    }

    this._visiting.add(key);
    const result = count(fragment);
    this._visiting.delete(key);
    memo.set(name, result);
    return result;
  }
}

/**
 * Counts, for a selection set with its fragment spreads expanded, the pairs of fields that
 * answer under the same response name (the alias, or else the field name), anywhere in it:
 * a name carried by n fields is n(n-1)/2 pairs. graphql-js's overlapping-fields check
 * compares such pairs, and when two same-named parents conflict it puts every conflicting
 * pair of their subfields into one error, so the number of pairs bounds both its work and
 * the size of its errors.
 *
 * Each fragment is counted once and the result reused. A fragment spread within itself or an
 * unknown fragment adds nothing, and nesting deeper than MAX_NESTING counts as past any limit.
 */
export class SameNamePairs {
  private readonly _fragments = new Map<string, FragmentDefinitionNode>();
  private readonly _known = new Map<string, Map<string, number>>();
  private readonly _visiting = new Set<string>();
  private _tooDeep = false;

  constructor(document: DocumentNode) {
    for (const definition of document.definitions) {
      if (definition.kind === Kind.FRAGMENT_DEFINITION) {
        this._fragments.set(definition.name.value, definition);
      }
    }
  }

  public count(selectionSet: SelectionSetNode): number {
    this._tooDeep = false;
    const names = new Map<string, number>();
    this._add(selectionSet, names, 0);
    if (this._tooDeep) {
      return Infinity;
    }

    let pairs = 0;
    for (const fields of names.values()) {
      pairs += (fields * (fields - 1)) / 2;
    }

    return pairs;
  }

  private _add(selectionSet: SelectionSetNode, names: Map<string, number>, depth: number): void {
    if (depth > MAX_NESTING) {
      this._tooDeep = true;
      return;
    }

    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        const name = (selection.alias ?? selection.name).value;
        names.set(name, (names.get(name) ?? 0) + 1);
        if (selection.selectionSet) {
          this._add(selection.selectionSet, names, depth + 1);
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        this._add(selection.selectionSet, names, depth + 1);
      } else {
        for (const [name, fields] of this._fragment(selection.name.value, depth + 1)) {
          names.set(name, (names.get(name) ?? 0) + fields);
        }
      }
    }
  }

  private _fragment(name: string, depth: number): Map<string, number> {
    const known = this._known.get(name);
    if (known) {
      return known;
    }

    const names = new Map<string, number>();
    const fragment = this._fragments.get(name);
    if (!fragment || this._visiting.has(name)) {
      return names;
    }

    this._visiting.add(name);
    this._add(fragment.selectionSet, names, depth);
    this._visiting.delete(name);
    this._known.set(name, names);
    return names;
  }
}

/**
 * How deep the introspection lists `fields`, `interfaces`, `possibleTypes` and `inputFields`
 * are nested inside a selection set, following fragment spreads, counted up to
 * MAX_INTROSPECTION_LISTS_DEPTH. Aliases do not hide a field.
 *
 * Each fragment is measured once and the result reused, so the work is linear in the size of
 * the document however the spreads are nested. A fragment spread within itself adds nothing
 * (such a document fails validation anyway), and nesting deeper than MAX_NESTING counts as
 * too deep.
 */
export class IntrospectionDepth {
  private readonly _fragments = new Map<string, FragmentDefinitionNode>();
  private readonly _known = new Map<string, number>();
  private readonly _visiting = new Set<string>();

  constructor(document: DocumentNode) {
    for (const definition of document.definitions) {
      if (definition.kind === Kind.FRAGMENT_DEFINITION) {
        this._fragments.set(definition.name.value, definition);
      }
    }
  }

  public lists(selectionSet: SelectionSetNode | undefined, depth = 0): number {
    if (!selectionSet) {
      return 0;
    }

    if (depth > MAX_NESTING) {
      return MAX_INTROSPECTION_LISTS_DEPTH;
    }

    let deepest = 0;
    for (const selection of selectionSet.selections) {
      let lists: number;
      if (selection.kind === Kind.FIELD) {
        lists =
          (INTROSPECTION_LISTS.has(selection.name.value) ? 1 : 0) +
          this.lists(selection.selectionSet, depth + 1);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        lists = this.lists(selection.selectionSet, depth + 1);
      } else {
        lists = this._fragment(selection.name.value, depth + 1);
      }

      if (lists >= MAX_INTROSPECTION_LISTS_DEPTH) {
        return MAX_INTROSPECTION_LISTS_DEPTH;
      }

      deepest = Math.max(deepest, lists);
    }

    return deepest;
  }

  private _fragment(name: string, depth: number): number {
    const known = this._known.get(name);
    if (known !== undefined) {
      return known;
    }

    const fragment = this._fragments.get(name);
    if (!fragment || this._visiting.has(name)) {
      return 0;
    }

    this._visiting.add(name);
    const result = this.lists(fragment.selectionSet, depth);
    this._visiting.delete(name);
    this._known.set(name, result);
    return result;
  }
}

/**
 * Whether an introspection selection nests `fields`, `interfaces`, `possibleTypes` or
 * `inputFields` MAX_INTROSPECTION_LISTS_DEPTH or more deep along one path inside `__schema` or
 * `__type`. The answer to such a query grows by a factor with every level: a few hundred
 * bytes of query can ask for gigabytes. This is the check graphql-js makes from version 16.9
 * (MaxIntrospectionDepthRule); the standard introspection query nests these lists once.
 */
export function introspectionTooDeep(document: DocumentNode): boolean {
  const depth = new IntrospectionDepth(document);
  let tooDeep = false;
  visit(document, {
    Field(node) {
      if (node.name.value !== "__schema" && node.name.value !== "__type") {
        return undefined;
      }

      if (depth.lists(node.selectionSet) >= MAX_INTROSPECTION_LISTS_DEPTH) {
        tooDeep = true;
        return BREAK;
      }

      return undefined;
    }
  });

  return tooDeep;
}

/**
 * The name of a fragment that no operation reaches through its spreads, or undefined.
 * graphql-js checks the selections of every fragment in the document, used or not, while the
 * limits here follow what the operations spread; a fragment left over would escape them.
 * Such a document fails validation in any case.
 */
export function unusedFragment(document: DocumentNode): string | undefined {
  const fragments = new Map<string, FragmentDefinitionNode>();
  const pending: string[] = [];
  const spreadsOf = (definition: DefinitionNode) =>
    visit(definition, {
      FragmentSpread(node) {
        pending.push(node.name.value);
      }
    });

  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    } else if (definition.kind === Kind.OPERATION_DEFINITION) {
      spreadsOf(definition);
    }
  }

  const used = new Set<string>();
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const fragment = fragments.get(name);
    if (fragment && !used.has(name)) {
      used.add(name);
      spreadsOf(fragment);
    }
  }

  for (const name of fragments.keys()) {
    if (!used.has(name)) {
      return name;
    }
  }

  return undefined;
}

/**
 * Counts every syntax node in the document: fields, names, arguments, values, directives,
 * variables and so on. Stops one past `cap`, so a huge document is not walked to its end.
 */
export function countDocumentNodes(document: DocumentNode, cap: number): number {
  let count = 0;
  visit(document, {
    enter() {
      count += 1;
      return count > cap ? BREAK : undefined;
    }
  });

  return count;
}

/** Counts every field written in the document, without expanding fragments; stops at `cap`. */
export function countDocumentFields(document: DocumentNode, cap: number): number {
  let count = 0;
  visit(document, {
    Field() {
      count += 1;
      return count >= cap ? BREAK : undefined;
    }
  });

  return Math.min(count, cap);
}

/**
 * Why the document breaks the limits, or undefined when it keeps them: more than `maxNodes`
 * syntax nodes in the whole document, more than `maxRootFields` top-level fields in an
 * operation, more than `maxTotalFields` fields in an operation with fragments expanded, more
 * than `maxTotalFields` fields written in the whole document, more than `maxSameNamePairs`
 * pairs of fields with the same response name or more than `maxAliases` aliased fields in an
 * operation with fragments expanded, or introspection lists nested too deeply. Fragment
 * cycles, unknown fragments and fragments that no operation uses are reported too.
 */
export function checkQueryLimits(
  document: DocumentNode,
  maxRootFields: number,
  maxTotalFields: number,
  maxNodes = DEFAULT_MAX_NODES,
  maxSameNamePairs = DEFAULT_MAX_SAME_NAME_PAIRS,
  maxAliases = DEFAULT_MAX_ALIASES
): string | undefined {
  if (countDocumentNodes(document, maxNodes) > maxNodes) {
    return `The document has more than ${maxNodes} syntax nodes.`;
  }

  const cap = Math.max(maxRootFields, maxTotalFields, maxAliases) + 1;
  if (countDocumentFields(document, cap) > maxTotalFields) {
    return `The document selects more than ${maxTotalFields} fields.`;
  }

  const counter = new FieldCounter(document, cap);
  const sameNames = new SameNamePairs(document);
  for (const definition of document.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) {
      continue;
    }

    if (counter.root(definition.selectionSet) > maxRootFields) {
      return `The operation selects more than ${maxRootFields} top-level fields.`;
    }

    if (counter.total(definition.selectionSet) > maxTotalFields) {
      return `The operation selects more than ${maxTotalFields} fields.`;
    }

    if (counter.problem) {
      return counter.problem;
    }

    if (sameNames.count(definition.selectionSet) > maxSameNamePairs) {
      return (
        `The operation has more than ${maxSameNamePairs} pairs of fields ` +
        "with the same response name."
      );
    }

    if (counter.aliased(definition.selectionSet) > maxAliases) {
      return `The operation uses more than ${maxAliases} aliases.`;
    }
  }

  const unused = unusedFragment(document);
  if (unused !== undefined) {
    return `Fragment "${unused}" is never used.`;
  }

  if (introspectionTooDeep(document)) {
    return "Maximum introspection depth exceeded";
  }

  return undefined;
}

/** How much of a variable error's message is answered. */
export const MAX_VARIABLE_MESSAGE_LENGTH = 500;

function refusal(message: string): HttpQueryError {
  return new HttpQueryError(
    400,
    JSON.stringify({
      errors: [{ message, extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }]
    }),
    true,
    { "Content-Type": "application/json" }
  );
}

/**
 * A validation rule enforcing checkQueryLimits. A document that breaks the limits stops
 * validation at once with a 400 answer, before any rule visits the document. List it before
 * graphql-depth-limit, which does its work when it is created.
 *
 * What each limit is for:
 * - The node limit. graphql-js 15 does not limit the number of validation errors, and every
 *   error costs a pass over the query text. A document that selects a few fields can still
 *   hold thousands of directives, list values, arguments, variables or operations, each of
 *   them an error; the field limits do not see those, the node limit counts them all.
 * - The field limits bound the work of execution, the number of field pairs graphql-js's
 *   overlapping-fields check compares, and graphql-depth-limit's work on nested fragment
 *   spreads.
 * - The limit on pairs of fields with the same response name bounds the errors of the
 *   overlapping-fields check: one such error names every conflicting pair of subfields below
 *   two conflicting fields, tens of thousands of them within the field limits.
 * - The alias limit bounds the size of the answer: a field selected once is answered once
 *   for each row, a field selected under 290 aliases 290 times.
 * - A fragment that no operation uses is refused because graphql-js checks the selections of
 *   every fragment in the document, while the limits above follow what the operations spread.
 * - The introspection limit bounds the size of the answer to an introspection query, which
 *   neither the field limits nor graphql-depth-limit (it skips introspection fields) do.
 *
 * The rule also stops validation, with the same 400 answer, once the other rules have
 * reported more than `maxErrors` errors: a few hundred fields that conflict pair by pair are
 * tens of thousands of errors. All the rules of one validation share one context and report
 * through it, so its `reportError` is wrapped here; every rule is created before the first
 * one visits the document, so this works wherever the rule is listed. Up to `maxErrors`
 * errors are answered as they always were.
 */
export function queryLimits(
  maxRootFields: number,
  maxTotalFields: number,
  maxNodes = DEFAULT_MAX_NODES,
  maxErrors = DEFAULT_MAX_VALIDATION_ERRORS,
  maxSameNamePairs = DEFAULT_MAX_SAME_NAME_PAIRS,
  maxAliases = DEFAULT_MAX_ALIASES
): ValidationRule {
  return (context) => {
    const problem = checkQueryLimits(
      context.getDocument(),
      maxRootFields,
      maxTotalFields,
      maxNodes,
      maxSameNamePairs,
      maxAliases
    );
    if (problem) {
      throw refusal(problem);
    }

    const reportError = context.reportError;
    let reported = 0;
    context.reportError = (error) => {
      reported += 1;
      if (reported > maxErrors) {
        throw refusal("Too many validation errors.");
      }

      return reportError.call(context, error);
    };

    return {};
  };
}

/**
 * Counts the line breaks in a text: a line feed, a carriage return, or the two together as
 * one. Stops one past `cap`.
 */
export function countLineBreaks(text: string, cap: number): number {
  let count = 0;
  for (let i = 0; i < text.length && count <= cap; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      count += 1;
    } else if (code === 13) {
      count += 1;
      if (text.charCodeAt(i + 1) === 10) {
        i += 1;
      }
    }
  }

  return count;
}

// The same 400 answer for a hook that runs after parsing: Apollo answers an error thrown
// there itself, and would put the JSON text of an HttpQueryError inside another error.
function operationRefusal(message: string): ValidationError {
  return new ValidationError(message);
}

/** The length of a value written as JSON; past any limit when it cannot be written. */
function jsonLength(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return Infinity;
  }
}

/**
 * A server plugin refusing, with the same 400 answer:
 * - before the query is parsed, a query text longer than `maxLength` characters or with more
 *   than `maxLines` line breaks, and an operation name that is not a string. Parsing and
 *   the node count above still read the whole text, and the request body may be up to 1 MB;
 *   and graphql-js finds the place of every error by counting the lines of the text from
 *   its start, once for each node the error names.
 * - before execution, variables that take more than `maxVariablesLength` characters as JSON,
 *   unless the operation is a mutation (a signed transaction is large), and variables that
 *   do not fit their declared types. For the latter graphql-js writes the whole offending
 *   value into each of up to 50 errors, a hundred times the size of the request; here the
 *   check stops at the first error and answers its first MAX_VARIABLE_MESSAGE_LENGTH
 *   characters.
 */
export function queryLengthLimit(
  maxLength: number,
  maxLines = DEFAULT_MAX_QUERY_LINES,
  maxVariablesLength = DEFAULT_MAX_QUERY_VARIABLES_LENGTH
): PluginDefinition {
  return {
    async requestDidStart() {
      return {
        async didResolveSource({ source, request }) {
          const operationName: unknown = request.operationName;
          if (operationName != null && typeof operationName !== "string") {
            throw refusal("operationName must be a string.");
          }

          if (source.length > maxLength) {
            throw refusal(`The query is longer than ${maxLength} characters.`);
          }

          if (countLineBreaks(source, maxLines) > maxLines) {
            throw refusal(`The query has more than ${maxLines} line breaks.`);
          }
        },

        async didResolveOperation({ request, operation, schema }) {
          // no operation: the name asked for is not in the document, or none was given for
          // a document of several; graphql-js answers that before it looks at variables
          if (!operation) {
            return;
          }

          const variables = request.variables ?? {};
          if (operation.operation !== "mutation" && jsonLength(variables) > maxVariablesLength) {
            throw operationRefusal(
              `The variables are longer than ${maxVariablesLength} characters.`
            );
          }

          const coerced = getVariableValues(
            schema,
            operation.variableDefinitions ?? [],
            variables,
            { maxErrors: 1 }
          );
          if (coerced.errors) {
            throw operationRefusal(
              coerced.errors[0].message.slice(0, MAX_VARIABLE_MESSAGE_LENGTH)
            );
          }
        }
      };
    }
  };
}
