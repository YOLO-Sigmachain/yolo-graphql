import { positiveIntSetting } from "../src/utils";

describe("positiveIntSetting", () => {
  const name = "TEST_POSITIVE_INT_SETTING";
  afterEach(() => {
    delete process.env[name];
    jest.restoreAllMocks();
  });

  it("uses the default when unset or empty", () => {
    expect(positiveIntSetting(name, 8)).toBe(8);
    process.env[name] = " ";
    expect(positiveIntSetting(name, 8)).toBe(8);
  });

  it("reads a positive integer", () => {
    process.env[name] = "12";
    expect(positiveIntSetting(name, 8)).toBe(12);
  });

  it("falls back to the default with one log line for anything else", () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
    for (const value of ["0", "-1", "1.5", "abc"]) {
      process.env[name] = value;
      expect(positiveIntSetting(name, 8)).toBe(8);
    }
    expect(logged).toHaveBeenCalledTimes(4);
  });
});
