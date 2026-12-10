import { ErrorHandler } from '@angular/core';
import { Observable, type Subscriber } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { completeSubscribers } from './complete-subscribers';

/**
 * A stream that keeps its subscribers in `subscribers`, as the services do.
 */
const stream = (subscribers: Set<Subscriber<number>>) =>
  new Observable<number>((subscriber) => {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
  });

describe('completeSubscribers', () => {
  it('completes every subscriber, which takes each out of the set', () => {
    const subscribers = new Set<Subscriber<number>>();
    const first = vi.fn();
    const second = vi.fn();
    stream(subscribers).subscribe({ complete: first });
    stream(subscribers).subscribe({ complete: second });

    completeSubscribers(subscribers, new ErrorHandler());

    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(subscribers.size).toBe(0);
  });

  it("completes the others when one's teardown throws, then reports it", () => {
    const subscribers = new Set<Subscriber<number>>();
    const failure = new Error('teardown');
    const errorHandler = new ErrorHandler();
    const reported: unknown[] = [];
    const later = vi.fn();
    vi.spyOn(errorHandler, 'handleError').mockImplementation((error) => {
      // Reported only once every subscriber has completed.
      expect(later).toHaveBeenCalledOnce();
      reported.push(error);
    });
    stream(subscribers)
      .subscribe()
      .add(() => {
        throw failure;
      });
    stream(subscribers).subscribe({ complete: later });

    completeSubscribers(subscribers, errorHandler);

    expect(later).toHaveBeenCalledOnce();
    expect(reported).toHaveLength(1);
    // RxJS gathers a teardown's errors in one error, with an errors list.
    expect((reported[0] as { errors: unknown[] }).errors).toEqual([failure]);
  });
});
