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

    const getLastHeaderId = jest.fn().mockResolvedValue("a");
    blockWatcher
      .start({ getMaxHeight, getLastHeaderId } as unknown as HeaderRepository, 5)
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

  it("reports a change of the last header as well as of the height", async () => {
    let tip = { height: 10, headerId: "a" };
    const repository = {
      getMaxHeight: jest.fn(async () => tip.height),
      getLastHeaderId: jest.fn(async () => tip.headerId)
    };
    const onNewBlock = jest.fn();
    const tick = async () => {
      jest.advanceTimersByTime(5000);
      await settle();
    };

    blockWatcher.start(repository as unknown as HeaderRepository, 5).onNewBlock(onNewBlock);
    await tick();
    expect(onNewBlock).toHaveBeenCalledTimes(1);

    // nothing new
    await tick();
    expect(onNewBlock).toHaveBeenCalledTimes(1);

    // another block at the same height
    tip = { height: 10, headerId: "b" };
    await tick();
    expect(onNewBlock).toHaveBeenCalledTimes(2);

    // a lower tip
    tip = { height: 9, headerId: "c" };
    await tick();
    expect(onNewBlock).toHaveBeenCalledTimes(3);
    expect(onNewBlock).toHaveBeenLastCalledWith(9);

    // and a higher one
    tip = { height: 11, headerId: "d" };
    await tick();
    expect(onNewBlock).toHaveBeenCalledTimes(4);

    await tick();
    expect(onNewBlock).toHaveBeenCalledTimes(4);
  });
});
