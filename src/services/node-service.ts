import axios, { AxiosError } from "axios";
import { MAX_MESSAGE_LENGTH, NODE_MAX_REPLY_BYTES, NODE_REQUEST_TIMEOUT_MS } from "../consts";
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
    return axios.post(this._baseUrl + "/transactions/check", transaction, requestLimits());
  }

  public submitTransaction(transaction: SignedTransactionInput) {
    return axios.post(this._baseUrl + "/transactions", transaction, requestLimits());
  }

  public getNodeInfo() {
    return axios.get(this._baseUrl + "/info", requestLimits());
  }
}

/**
 * Limits for one node request. `timeout` only ends a request on which nothing arrives; the
 * signal ends it after the same time however slowly the reply trickles in. A reply larger
 * than NODE_MAX_REPLY_BYTES is not read to its end, and redirects are not followed.
 */
function requestLimits() {
  // AbortSignal.timeout exists from Node 17.3; the Node typings in use do not declare it
  const signals = AbortSignal as unknown as { timeout(milliseconds: number): AbortSignal };
  return {
    timeout: NODE_REQUEST_TIMEOUT_MS,
    signal: signals.timeout(NODE_REQUEST_TIMEOUT_MS),
    maxContentLength: NODE_MAX_REPLY_BYTES,
    maxRedirects: 0
  };
}

/**
 * The reason the node gave for a refusal, for the client: its `detail` when that is a text,
 * at most MAX_MESSAGE_LENGTH characters of it, or else `fallback`.
 */
export function nodeDetail(detail: unknown, fallback: string): string {
  return typeof detail === "string" ? detail.slice(0, MAX_MESSAGE_LENGTH) : fallback;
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
