import { respBulk, respPush, type RespValue } from '../resp/codec.js';
import { globMatcher } from './glob.js';
import type { Session } from './session.js';

/**
 * Pub/Sub never touches a chest: messages are not data at rest. Redis does not store them either.
 */
export class PubSub {
  private readonly subscribers = new Set<Session>();

  subscribe(session: Session, kind: 'channels' | 'patterns', name: string): void {
    session[kind].add(name);
    this.subscribers.add(session);
  }

  unsubscribe(session: Session, kind: 'channels' | 'patterns', name: string): void {
    session[kind].delete(name);
    if (session.subscriptions === 0) this.subscribers.delete(session);
  }

  drop(session: Session): void {
    session.channels.clear();
    session.patterns.clear();
    this.subscribers.delete(session);
  }

  publish(channel: string, message: string): number {
    let receivers = 0;
    const send = (session: Session, parts: string[]) => {
      receivers++;
      session.push(respPush(parts.map(respBulk)));
    };
    for (const session of this.subscribers) {
      if (session.channels.has(channel)) send(session, ['message', channel, message]);
      for (const pattern of session.patterns) {
        if (globMatcher(pattern)(channel)) send(session, ['pmessage', pattern, channel, message]);
      }
    }
    return receivers;
  }

  receivers(channel: string): number {
    let count = 0;
    for (const session of this.subscribers) {
      if (session.channels.has(channel)) count++;
      for (const pattern of session.patterns) if (globMatcher(pattern)(channel)) count++;
    }
    return count;
  }

  channels(pattern?: string): string[] {
    const names = new Set([...this.subscribers].flatMap((s) => [...s.channels]));
    return pattern === undefined ? [...names] : [...names].filter(globMatcher(pattern));
  }

  channelSubscribers(channel: string): number {
    return [...this.subscribers].filter((s) => s.channels.has(channel)).length;
  }

  patternCount(): number {
    return new Set([...this.subscribers].flatMap((s) => [...s.patterns])).size;
  }
}

export const subscriptionReply = (kind: string, name: string | null, count: number): RespValue =>
  respPush([respBulk(kind), respBulk(name), { kind: 'integer', value: count }]);

