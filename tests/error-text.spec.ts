import { errorText } from "../src/utils";

describe("errorText", () => {
  it("gives the code and the first line of the message", () => {
    const error = Object.assign(new Error("connect refused\n    at somewhere (file.js:1:1)"), {
      code: "ECONNREFUSED"
    });
    expect(errorText(error)).toBe("ECONNREFUSED connect refused");
  });

  it("does not repeat a code the message already holds, and shortens long text", () => {
    const error = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" });
    expect(errorText(error)).toBe("connect ECONNREFUSED 127.0.0.1:1");
    expect(errorText("x".repeat(300))).toHaveLength(203);
  });
});
