import { HttpQueryError, PluginDefinition } from "apollo-server-core";
import {
  BREAK,
  DocumentNode,
  FragmentDefinitionNode,
  Kind,
  SelectionSetNode,
  ValidationRule,
  visit
} from "graphql";
import { DEFAULT_MAX_NODES, DEFAULT_MAX_VALIDATION_ERRORS } from "../consts";

/** Selection sets and fragment spreads nested deeper than this count as too large. */
const MAX_NESTING = 64;

/** Introspection fields that answer with a list of types or fields. */
const INTROSPECTION_LISTS = new Set(["fields", "interfaces", "possibleTypes", "inputFields"]);

/** Introspection lists nested this deep along one path are refused. */
export const MAX_INTROSPECTION_LISTS_DEPTH = 3;

/**
 * Counts the fields an operation selects. `root` counts the top-level fields (aliases count
 * separately, fragments at the top level are counted through); `total` counts every field
 * with each fragment spread expanded, so a fragment used 100 times counts 100 times.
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
 * than `maxTotalFields` fields written in the whole document, or introspection lists nested
 * too deeply. Fragment cycles and unknown fragments are reported too.
 */
export function checkQueryLimits(
  document: DocumentNode,
  maxRootFields: number,
  maxTotalFields: number,
  maxNodes = DEFAULT_MAX_NODES
): string | undefined {
  if (countDocumentNodes(document, maxNodes) > maxNodes) {
    return `The document has more than ${maxNodes} syntax nodes.`;
  }

  const cap = Math.max(maxRootFields, maxTotalFields) + 1;
  if (countDocumentFields(document, cap) > maxTotalFields) {
    return `The document selects more than ${maxTotalFields} fields.`;
  }

  const counter = new FieldCounter(document, cap);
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
  }

  if (introspectionTooDeep(document)) {
    return "Maximum introspection depth exceeded";
  }

  return undefined;
}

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
  maxErrors = DEFAULT_MAX_VALIDATION_ERRORS
): ValidationRule {
  return (context) => {
    const problem = checkQueryLimits(
      context.getDocument(),
      maxRootFields,
      maxTotalFields,
      maxNodes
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
 * A server plugin refusing, with the same 400 answer, a query text longer than `maxLength`
 * characters before it is parsed: parsing and the node count above still read the whole
 * text, and the request body may be up to 1 MB.
 */
export function queryLengthLimit(maxLength: number): PluginDefinition {
  return {
    async requestDidStart() {
      return {
        async didResolveSource({ source }) {
          if (source.length > maxLength) {
            throw refusal(`The query is longer than ${maxLength} characters.`);
          }
        }
      };
    }
  };
}
