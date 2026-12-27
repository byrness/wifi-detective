declare const checked: unique symbol;

/**
 * Proof that this Mac is on a network right now, needed to save anything measured there. Only `whileOn` in
 * server/current-network.ts makes one, just after checking, because a result saved to the wrong network can't be put right.
 */
export interface OnNetwork {
  readonly id: string;
  readonly [checked]: true;
}

/** Proof that this Mac hasn't left the network a scan started on, which may not have been saved yet. */
export interface Stayed {
  readonly [checked]: "stayed";
}
