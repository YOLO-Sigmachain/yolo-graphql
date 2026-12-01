import { AxiosError, AxiosHeaders } from "axios";
import { describeNodeError } from "../../src/services/node-service";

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
