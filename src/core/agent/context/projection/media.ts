import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { ImageContent } from '@earendil-works/pi-ai';
import { imageDimensions } from '../image-tokens';
import { createHash } from 'node:crypto';

type MediaMessage = Extract<AgentMessage, { role: 'toolResult' | 'user' }>;
interface Frame {
  index: number;
  block: number;
  identity: string;
  attachment: boolean;
  ordinal: number;
  image: ImageContent;
  round: number;
}

function label(frame: Frame, repeated: boolean) {
  const dimensions = imageDimensions(frame.image.data);
  const size = dimensions ? ' ' + dimensions.width + 'x' + dimensions.height : '';
  const source = frame.attachment ? 'user attachment' : 'tool image';
  const reason = repeated ? 'repeated in later context' : 'omitted to fit the context window';
  return {
    type: 'text' as const,
    text: '[Earlier ' + source + ' ' + frame.ordinal + size + ' ' + reason + '.]',
  };
}

export class MediaWindow {
  private readonly tools: Frame[] = [];
  private readonly attachments: Frame[] = [];
  private readonly copies: Frame[] = [];
  private readonly latest = new Map<string, Frame>();
  private readonly retired = new Set<Frame>();
  private userIndex = -1;
  private round = 0;
  private tool = 0;
  private attachment = 0;
  private copy = 0;

  observe(message: AgentMessage, index: number) {
    if (message.role === 'assistant') {
      if (message.stopReason !== 'error' && message.stopReason !== 'aborted') this.round++;
      return;
    }
    if (message.role === 'user') this.userIndex = index;
    if (
      (message.role !== 'user' && message.role !== 'toolResult') ||
      typeof message.content === 'string'
    )
      return;
    let ordinal = 0;
    for (const [block, image] of message.content.entries()) {
      if (image.type !== 'image') continue;
      const identity = image.mimeType + ':' + createHash('sha256').update(image.data).digest('hex');
      const frame: Frame = {
        image,
        index,
        block,
        identity,
        ordinal: ++ordinal,
        round: this.round,
        attachment: message.role === 'user',
      };
      const previous = this.latest.get(identity);
      if (previous && previous.index !== index) this.copies.push(previous);
      this.latest.set(identity, frame);
      if (frame.attachment) this.attachments.push(frame);
      else this.tools.push(frame);
    }
  }

  private eligible(frame: Frame) {
    if (frame.attachment) return frame.index < this.userIndex;
    return frame.round < this.round || frame.index < this.userIndex;
  }

  private *candidates(includeAttachments: boolean) {
    while (this.copy < this.copies.length) {
      const candidate = this.copies[this.copy]!;
      if (!this.eligible(candidate)) break;
      this.copy++;
      yield candidate;
    }
    while (this.tool < this.tools.length) {
      const candidate = this.tools[this.tool]!;
      if (!this.eligible(candidate)) break;
      this.tool++;
      yield candidate;
    }
    if (includeAttachments) {
      while (this.attachment < this.attachments.length) {
        const candidate = this.attachments[this.attachment]!;
        if (!this.eligible(candidate)) break;
        this.attachment++;
        yield candidate;
      }
    }
  }

  reclaim(
    required: number,
    includeAttachments: boolean,
    current: (index: number) => AgentMessage,
    replace: (index: number, message: MediaMessage, saved: number) => void,
    estimate: (message: AgentMessage) => number,
  ) {
    let needed = required;
    for (const frame of this.candidates(includeAttachments)) {
      if (this.retired.has(frame)) continue;
      const message = current(frame.index);
      if (
        (message.role !== 'toolResult' && message.role !== 'user') ||
        typeof message.content === 'string'
      )
        continue;
      const content = message.content.slice();
      const at = content[frame.block] === frame.image ? frame.block : content.indexOf(frame.image);
      if (at === -1) continue;
      const latest = this.latest.get(frame.identity);
      const repeated = latest !== undefined && latest !== frame && !this.retired.has(latest);
      content[at] = label(frame, repeated);
      const replacement = { ...message, content };
      const saved = estimate(message) - estimate(replacement);
      if (saved <= 0) continue;
      this.retired.add(frame);
      replace(frame.index, replacement, saved);
      needed -= saved;
      if (needed <= 0) break;
    }
  }
}
