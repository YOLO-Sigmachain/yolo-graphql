import { HttpQueryError } from "apollo-server-core";
import {
  BREAK,
  DocumentNode,
  FragmentDefinitionNode,
  Kind,
  SelectionSetNode,
  ValidationRule,
  visit
} from "graphql";

/** Selection sets and fragment spreads nested deeper than this count as too large. */
const MAX_NESTING = 64;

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
 * Why the document breaks the limits, or undefined when it keeps them: more than
 * `maxRootFields` top-level fields in an operation, more than `maxTotalFields` fields in an
 * operation with fragments expanded, or more than `maxTotalFields` fields written in the
 * whole document. Fragment cycles and unknown fragments are reported too.
 */
export function checkQueryLimits(
  document: DocumentNode,
  maxRootFields: number,
  maxTotalFields: number
): string | undefined {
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

  return undefined;
}

/**
 * A validation rule enforcing checkQueryLimits. A document that breaks the limits stops
 * validation at once with a 400 answer, before any rule visits the document: graphql-js's
 * overlapping-fields check can take seconds on a large document, and graphql-depth-limit,
 * which does its work when it is created, on nested fragment spreads. List it before
 * graphql-depth-limit.
 */
export function queryLimits(maxRootFields: number, maxTotalFields: number): ValidationRule {
  return (context) => {
    const problem = checkQueryLimits(context.getDocument(), maxRootFields, maxTotalFields);
    if (problem) {
      throw new HttpQueryError(
        400,
        JSON.stringify({
          errors: [{ message: problem, extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }]
        }),
        true,
        { "Content-Type": "application/json" }
      );
    }

    return {};
  };
}
