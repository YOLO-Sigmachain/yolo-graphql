import axios from "axios";
import { nodeService } from '../../src/services/node-service';

jest.mock('axios');

describe('NodeService', () => {
  afterEach(() => {
    jest.resetAllMocks();
  });

  /**
   * @description Test if the checkUrl runs without throwing an error
   * @expected Should not throw an error
   */
  it('Should not return error while checking URL', () => {
    expect(() => {
      nodeService.checkUrl();
    }).not.toThrowError();
  });

  /**
   * @description Load the service with a missing or unprefixed node address
   * @expected Should load without an error, and checkUrl should throw
   */
  it('Should load with a bad address and fail the URL check', async() => {
    const { ERGO_NODE_ADDRESS, ERGO_NODE_HOST } = process.env;
    try {
      for (const name of ['ERGO_NODE_HOST', 'ERGO_NODE_ADDRESS']) {
        delete process.env[name];
      }
      jest.resetModules();
      const missing = await import('../../src/services/node-service');
      expect(() => missing.nodeService.checkUrl()).toThrowError('ERGO_NODE_ADDRESS is undefined.');

      process.env.ERGO_NODE_ADDRESS = 'node.example.com:9053';
      jest.resetModules();
      const unprefixed = await import('../../src/services/node-service');
      expect(() => unprefixed.nodeService.checkUrl()).toThrowError(
        'ERGO_NODE_ADDRESS should be http:// or https:// prefixed.'
      );
    } finally {
      process.env.ERGO_NODE_ADDRESS = ERGO_NODE_ADDRESS;
      if (ERGO_NODE_HOST !== undefined) {
        process.env.ERGO_NODE_HOST = ERGO_NODE_HOST;
      }
    }
  });

  /**
   * @description Run getNodeInfo to feth the info from the node
   * @expected Should return nodeInfo
   */
  it('Should return nodeInfo', async() => {
    axios.get = jest.fn().mockResolvedValue({ nodeInfo: 1 });
    const nodeInfo = await nodeService.getNodeInfo();
    expect(nodeInfo).toEqual({ nodeInfo: 1 });
  });

  /**
   * @description Run the three node requests and inspect the options passed to axios
   * @expected Should set a time limit that does not depend on idle time, a reply size limit and no redirects
   */
  it('Should limit the time and the size of every node request', async() => {
    const get = jest.fn().mockResolvedValue({});
    const post = jest.fn().mockResolvedValue({});
    axios.get = get;
    axios.post = post;

    await nodeService.getNodeInfo();
    await nodeService.checkTransaction(null as never);
    await nodeService.submitTransaction(null as never);

    for (const options of [get.mock.calls[0][1], post.mock.calls[0][2], post.mock.calls[1][2]]) {
      expect(options).toMatchObject({ timeout: 10000, maxContentLength: 1000000, maxRedirects: 0 });
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.signal.aborted).toBe(false);
    }
    // each request has its own clock
    expect(post.mock.calls[0][2].signal).not.toBe(post.mock.calls[1][2].signal);
  });

  /**
   * @description Run checkTransaction to check the transaction
   * @expected Should return transaction
   */
  it('Should return transaction', async() => {
    axios.post = jest.fn().mockResolvedValue({ transaction: 1 });
    const transaction = await nodeService.checkTransaction(null as any);
    expect(transaction).toEqual({ transaction: 1 });
  });

  /**
   * @description Run submitTransaction to submit the transaction
   * @expected Should return transaction
   */ 
  it('Should return transaction', async() => {
    axios.post = jest.fn().mockResolvedValue({ transaction: 1 });
    const transaction = await nodeService.submitTransaction(null as any);
    expect(transaction).toEqual({ transaction: 1 });
  });

});
