import axios, { AxiosError } from "axios";
import { NODE_REQUEST_TIMEOUT_MS } from "../consts";
import { SignedTransactionInput } from "../graphql/input-types";
import { errorText } from "../utils";

const HTTP_PREFIX_PATTERN = /^http(s?):\/\//;

class NodeService {
  private _baseUrl: string;

  // The address is not checked here: this runs while the module loads, where a throw would
  // end the process with a stack trace. Start-up calls checkUrl before the server listens.
  constructor() {
    this._baseUrl = process.env.ERGO_NODE_HOST || process.env.ERGO_NODE_ADDRESS;
  }

  /** Throws when the node address is missing or not an http(s) URL. */
  public checkUrl(): void {
    if (!this._baseUrl) {
      throw Error("ERGO_NODE_ADDRESS is undefined.");
    } else if (!HTTP_PREFIX_PATTERN.test(this._baseUrl)) {
      throw Error("ERGO_NODE_ADDRESS should be http:// or https:// prefixed.");
    }
  }

  public checkTransaction(transaction: SignedTransactionInput) {
    return axios.post(this._baseUrl + "/transactions/check", transaction, {
      timeout: NODE_REQUEST_TIMEOUT_MS
    });
  }

  public submitTransaction(transaction: SignedTransactionInput) {
    return axios.post(this._baseUrl + "/transactions", transaction, {
      timeout: NODE_REQUEST_TIMEOUT_MS
    });
  }

  public getNodeInfo() {
    return axios.get(this._baseUrl + "/info", { timeout: NODE_REQUEST_TIMEOUT_MS });
  }
}

/**
 * One short line for a failed node request: method, path, and the status or error code.
 * Never the full URL, which can carry credentials, and never headers.
 */
export function describeNodeError(error: unknown): string {
  if (!(error instanceof AxiosError)) {
    return `Node request failed: ${errorText(error)}`;
  }

  const method = (error.config?.method ?? "?").toUpperCase();
  let path = "?";
  try {
    path = new URL(error.config?.url ?? "").pathname;
  } catch {
    // keep "?"
  }

  const outcome = error.response ? `HTTP ${error.response.status}` : error.code ?? "no response";
  return `Node request failed: ${method} ${path}: ${outcome}`;
}

export const nodeService = new NodeService();
