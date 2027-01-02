/**
 * What the remote stands on. Vega says when something gets or loses the focus, and nothing when the thing that had it goes
 * away with its page. Then nothing has it, and the next keys go to waste or elsewhere. Here it is known, so that a page can take it back.
 */
export interface Spot { current: unknown }
export class Standing<P> {
  #at: { spot: Spot; page: P | undefined } | undefined;
  /** Someone types. The keyboard has the focus then, and must keep it. */
  typing = false;
  /** `page` is undefined for what belongs to none, such as the menu. */
  on(spot: Spot, page?: P): void {
    this.#at = { spot, page };
  }
  /** The next may have said that it has the focus before this one says that it lost it. */
  off(spot: Spot): void {
    if (this.#at?.spot === spot) this.#at = undefined;
  }
  /** Another page covers this one. Vega does not always say that what is on it lost the focus. */
  leave(page: P): void {
    if (this.#at?.page === page) this.#at = undefined;
  }
  /** Whether the viewer can go on from here while this page is shown. What stands on a page behind it is out of reach. */
  holds(page?: P): boolean {
    if (this.typing) return true;
    return !!this.#at?.spot.current && (page === undefined || this.#at.page === undefined || this.#at.page === page);
  }
}

/** Where the focus goes back to: what had it last, or what the page begins with, or else anything that is there. */
export function backTo<S extends Spot>(last: S | undefined, all: Iterable<readonly [S, boolean]>): S | undefined {
  if (last?.current) return last;
  const there = [...all].filter(([s]) => s.current);
  return (there.find(([, first]) => first) ?? there[0])?.[0];
}
