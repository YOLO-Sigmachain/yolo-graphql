import { blockWatcher } from "../src/block-watcher";
import { HeaderRepository } from "../src/context/header-repository";

// lets the promise callbacks of the read that just started run
async function settle() {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
}

describe("blockWatcher", () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ["performance"] }));
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("does not report a new block when a read fails, and keeps reading", async () => {
    const logged: string[] = [];
    jest.spyOn(console, "error").mockImplementation((line) => logged.push(String(line)));
    const getMaxHeight = jest
      .fn()
      .mockRejectedValueOnce(new Error("timeout exceeded when trying to connect"))
      .mockRejectedValueOnce(new Error("timeout exceeded when trying to connect"))
      .mockResolvedValue(7);
    const onNewBlock = jest.fn();

    blockWatcher
      .start({ getMaxHeight } as unknown as HeaderRepository, 5)
      .onNewBlock(onNewBlock);

    for (let read = 1; read <= 2; read++) {
      jest.advanceTimersByTime(5000);
      await settle();
      expect(getMaxHeight).toHaveBeenCalledTimes(read);
      expect(onNewBlock).not.toHaveBeenCalled();
    }

    expect(logged).toEqual([
      "Block watcher: timeout exceeded when trying to connect",
      "Block watcher: timeout exceeded when trying to connect"
    ]);

    jest.advanceTimersByTime(5000);
    await settle();
    expect(getMaxHeight).toHaveBeenCalledTimes(3);
    expect(onNewBlock).toHaveBeenCalledTimes(1);
    expect(onNewBlock).toHaveBeenCalledWith(7);

    // the same height again is not a new block
    jest.advanceTimersByTime(5000);
    await settle();
    expect(getMaxHeight).toHaveBeenCalledTimes(4);
    expect(onNewBlock).toHaveBeenCalledTimes(1);
  });
});
