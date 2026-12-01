import { ErgoAddress } from "@fleet-sdk/core";
import { UserInputError } from "apollo-server";
import { ADDRESS_CACHE_SIZE, DEFAULT_MAX_ADDRESS_LENGTH } from "./consts";

export function removeUndefined(value: Record<string, unknown>) {
  const result: Record<string, unknown> = {};
  for (const key in value) {
    const val = value[key];
    if (val !== undefined && val !== null) {
      result[key] = val;
    }
  }

  return result;
}

/** One short line describing an error, for logs: no stack, no attached objects. */
export function errorText(error: unknown, maxLength = 200): string {
  let text: string;
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const message = error.message.split("\n")[0];
    text = typeof code === "string" && !message.includes(code) ? `${code} ${message}` : message;
    text = text || error.name;
  } else {
    text = String(error);
  }

  return text.length > maxLength ? text.slice(0, maxLength) + "..." : text;
}

/** A positive integer setting from the environment, or `defaultValue` when it is unset or invalid. */
export function positiveIntSetting(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return defaultValue;
  }

  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    console.error(`${name} must be a positive integer; using ${defaultValue}`);
    return defaultValue;
  }

  return value;
}

/** The longest address accepted, in characters. */
export const MAX_ADDRESS_LENGTH = positiveIntSetting(
  "MAX_ADDRESS_LENGTH",
  DEFAULT_MAX_ADDRESS_LENGTH
);

// address -> ergo tree, or the error its decoding raised; the least recently used entry goes first
const decodedAddresses = new Map<string, string | Error>();

/**
 * The ergo tree of a base58 address. Decoding base58 takes time that grows with the square
 * of the length, on the thread that serves every request, so an address longer than
 * MAX_ADDRESS_LENGTH is refused before decoding, and results, failures included, are kept
 * for the ADDRESS_CACHE_SIZE most recently used addresses: one address is decoded once
 * however often a request repeats it.
 */
export function addressToErgoTree(address: string): string {
  if (address.length > MAX_ADDRESS_LENGTH) {
    throw new UserInputError(`An address is longer than ${MAX_ADDRESS_LENGTH} characters.`);
  }

  let decoded = decodedAddresses.get(address);
  if (decoded === undefined) {
    try {
      decoded = ErgoAddress.fromBase58(address).ergoTree;
    } catch (e) {
      decoded = e instanceof Error ? e : new Error(String(e));
    }

    if (decodedAddresses.size >= ADDRESS_CACHE_SIZE) {
      decodedAddresses.delete(decodedAddresses.keys().next().value as string);
    }
  } else {
    decodedAddresses.delete(address);
  }

  decodedAddresses.set(address, decoded);
  if (decoded instanceof Error) {
    throw decoded;
  }

  return decoded;
}
