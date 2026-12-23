/**
 * Wire names shared by the bridge client and the in-runtime server extension.
 * Kept free of runtime imports so both sides can load it.
 */
export const LARK_STEER = 'lark/steer';
/** Take back a steered message that the model has not read yet. */
export const LARK_WITHDRAW = 'lark/withdraw';
export const LARK_INTERRUPT = 'lark/interrupt';
/** Switch one session between its normal permission preset and unrestricted access. */
export const LARK_PERMISSION = 'lark/permission';
/** Move one session to another model from its next step on. */
export const LARK_MODEL = 'lark/model';
/** Keep a goal from starting its next round, also while no turn is running. */
export const LARK_PAUSE_GOAL = 'lark/pause-goal';
export const LARK_ASSISTANT_STREAM = 'lark.assistant-stream';

export interface LarkSteerResult {
  accepted: boolean;
  messageId?: string;
}

export interface LarkInterruptResult {
  interrupted: boolean;
}

export interface LarkPauseGoalResult {
  paused: boolean;
}

export interface LarkModelResult {
  /** False when this process has no such session or provider. */
  selected: boolean;
}
