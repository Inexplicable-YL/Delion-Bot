import type {
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Model,
  Api,
  SimpleStreamOptions,
} from '@earendil-works/pi-ai';
export interface AssistantMessageEventStream extends AsyncIterable<AssistantMessageEvent> {
  result(): Promise<AssistantMessage>;
}
export type StreamFn = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;
