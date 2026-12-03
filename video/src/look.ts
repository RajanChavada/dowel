import {createContext, useContext} from 'react';

/**
 * How a cut of the film is dressed. The content, the beats and the timing are the same in
 * every cut; only the caption type and the window's placement change.
 */
export type Look = {
  /** `sans`: bold Figtree, revealed from a mask. `typewriter`: IBM Plex Mono, typed on. */
  readonly captions: 'sans' | 'typewriter';
  /**
   * `fixed`: the terminal never moves. `moving`: it docks to one side for the beats that need
   * few columns (both merges and the repair), with the caption beside it.
   */
  readonly layout: 'fixed' | 'moving';
  /** `long` holds each beat a little longer, for reading (see pace.ts). Left out, the film runs its original 30 seconds. */
  readonly pace?: 'original' | 'long';
};

/** The original cut. A composition that passes no look gets this one. */
export const CLASSIC: Look = {captions: 'sans', layout: 'fixed'};

export const LookContext = createContext<Look>(CLASSIC);
export const useLook = (): Look => useContext(LookContext);
