import { AxiosError, AxiosHeaders } from "axios";
import { describeNodeError, nodeDetail } from "../../src/services/node-service";

describe("describeNodeError", () => {
  it("names the method, the path and the status, never credentials or headers", () => {
    const config = {
      method: "post",
      url: "http://user:secret@node.example:9052/transactions",
      headers: new AxiosHeaders({ api_key: "hidden" })
    };
    const response = { status: 400, statusText: "", data: {}, headers: {}, config };
    const error = new AxiosError("Request failed", "ERR_BAD_REQUEST", config, {}, response);

    const line = describeNodeError(error);
    expect(line).toBe("Node request failed: POST /transactions: HTTP 400");
    expect(line).not.toMatch(/secret|user|hidden|example/);
  });

  it("names the error code when there is no response", () => {
    const config = { method: "get", url: "http://node.example/info", headers: new AxiosHeaders() };
    expect(describeNodeError(new AxiosError("timeout of 10000ms exceeded", "ECONNABORTED", config))).toBe(
      "Node request failed: GET /info: ECONNABORTED"
    );
  });

  it("describes other errors in one line", () => {
    expect(describeNodeError(new Error("first line\nsecond line"))).toBe(
      "Node request failed: first line"
    );
  });
});

describe("nodeDetail", () => {
  it("passes the node's reason on, at most its first 1000 characters", () => {
    expect(nodeDetail("Malformed transaction: inputs not in UTXO.", "refused")).toBe(
      "Malformed transaction: inputs not in UTXO."
    );
    expect(nodeDetail("d".repeat(30000), "refused")).toBe("d".repeat(1000));
  });

  it("uses the fallback when the node gives no reason or not a text", () => {
    expect(nodeDetail(undefined, "The node refused the transaction")).toBe(
      "The node refused the transaction"
    );
    expect(nodeDetail(null, "refused")).toBe("refused");
    expect(nodeDetail({ a: [1, 2, { b: "c" }] }, "refused")).toBe("refused");
    expect(nodeDetail(400, "refused")).toBe("refused");
  });
});
