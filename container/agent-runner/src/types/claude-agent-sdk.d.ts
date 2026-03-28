// Minimal ambient type declarations for '@anthropic-ai/claude-agent-sdk'.
// These are only to satisfy the TypeScript compiler in this package.
// At runtime, the actual SDK implementation is loaded from node_modules.

declare module '@anthropic-ai/claude-agent-sdk' {
  export interface PreCompactHookInput {
    transcript_path?: string;
    session_id?: string;
    // Allow additional properties from the real SDK without strict typing
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }

  export interface PreToolUseHookInput {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tool_input?: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }

  export interface PostToolUseHookInput {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }

  export interface PostToolUseFailureHookInput {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export type HookCallback = (input: any, toolUseId: any, context: any) => any;

  // Very loose typing for the query helper – good enough for local compilation.
  export interface QueryOptions {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }

  export interface QueryArgs {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prompt: any;
    options?: QueryOptions;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function query(args: QueryArgs): AsyncIterable<any>;
}


