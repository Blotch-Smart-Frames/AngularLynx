/**
 * LynxReminders in rendered specs.
 *
 * There are no reminders in a spec, so the setup file gives the environment a
 * reminders module that setReminderLists(), setReminders(),
 * setRemindersPermission() and setRemindersError() fill. The answers go through the background
 * thread, as the shell's do.
 */

import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxReminders,
  type RemindersError,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  setReminderLists,
  setReminders,
  setRemindersError,
  setRemindersPermission,
  waitForUpdate,
} from './index.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

@Component({
  selector: 'reminders-today',
  imports: [LYNX_ELEMENTS],
  template: `
    <text>Permission: {{ reminders.permission() }}</text>
    <view (bindtap)="load()"><text>Load</text></view>
    <view (bindtap)="load(true)"><text>Load all</text></view>
    <view (bindtap)="loadOnly()"><text>Load reminders only</text></view>
    <view (bindtap)="ask()"><text>Ask</text></view>
    <text>{{ status() }}</text>
  `,
})
class Today {
  readonly reminders = inject(LynxReminders);
  readonly status = signal('Nothing yet');

  async ask(): Promise<void> {
    this.status.set(`Asked: ${await this.reminders.requestPermission()}`);
  }

  async loadOnly(): Promise<void> {
    await this.reminders
      .reminders()
      .catch((error: RemindersError) => this.status.set(error.code));
  }

  async load(includeCompleted = false): Promise<void> {
    try {
      const lists = await this.reminders.lists();
      const found = await this.reminders.reminders({ includeCompleted });
      const titles = new Map(lists.map((list) => [list.id, list.title]));
      this.status.set(
        found
          .map((item) => `${titles.get(item.listId)}/${item.id}/${item.title}`)
          .join(', ') || 'None',
      );
    } catch (error) {
      this.status.set((error as RemindersError).code);
    }
  }
}

const tap = async (label: string) => {
  fireEvent.tap(screen.getByText(label));
  await settle();
};

describe('the fake reminders', () => {
  it('start with one empty list and nobody asked, and the person allows an app that reads', async () => {
    await render(Today);
    await settle();
    expect(screen.getByText('Permission: undetermined')).toBeInTheDocument();
    await tap('Load');
    expect(screen.getByText('None')).toBeInTheDocument();
    expect(screen.getByText('Permission: granted')).toBeInTheDocument();
  });

  it('give the reminders in their lists, the completed ones only when asked', async () => {
    setReminderLists([{ title: 'Groceries' }, { id: 'list-1', title: 'Work' }]);
    setReminders([
      { title: 'Milk' },
      { id: 'reminder-1', title: 'Report', listId: 'list-1' },
      { title: 'Eggs', completed: true },
      { title: 'Lost', listId: 'gone' },
    ]);
    await render(Today);
    await tap('Load');
    // The ids the spec gave aren't given again.
    expect(
      screen.getByText('Groceries/reminder-2/Milk, Work/reminder-1/Report'),
    ).toBeInTheDocument();
    await tap('Load all');
    expect(
      screen.getByText(
        'Groceries/reminder-2/Milk, Work/reminder-1/Report, Groceries/reminder-3/Eggs',
      ),
    ).toBeInTheDocument();
  });

  it('give nothing without a list to hold it', async () => {
    setReminderLists([]);
    setReminders([{ title: 'Milk' }]);
    await render(Today);
    await tap('Load');
    expect(screen.getByText('None')).toBeInTheDocument();
  });

  it('allow an app that asks, and keep an answer already given', async () => {
    await render(Today);
    await tap('Ask');
    expect(screen.getByText('Asked: granted')).toBeInTheDocument();
    setRemindersPermission('denied');
    await tap('Ask');
    expect(screen.getByText('Asked: denied')).toBeInTheDocument();
  });

  it('fail with what the spec says until it says otherwise, and keep the permission', async () => {
    setReminders([{ title: 'Milk' }]);
    setRemindersError('network');
    await render(Today);
    await tap('Load');
    expect(screen.getByText('network')).toBeInTheDocument();
    expect(screen.getByText('Permission: granted')).toBeInTheDocument();
    setRemindersError('rate-limited');
    await tap('Load reminders only');
    expect(screen.getByText('rate-limited')).toBeInTheDocument();
    setRemindersError(undefined);
    await tap('Load');
    expect(screen.getByText('Reminders/reminder-1/Milk')).toBeInTheDocument();
  });

  it('refuse a read of the reminders too, not only of the lists', async () => {
    setRemindersPermission('denied');
    await render(Today);
    await tap('Load reminders only');
    expect(screen.getByText('permission-denied')).toBeInTheDocument();
  });

  it('refuse an app the person denied, and one that has no reminders', async () => {
    setRemindersPermission('denied');
    await render(Today);
    await tap('Load');
    expect(screen.getByText('permission-denied')).toBeInTheDocument();
    setRemindersPermission('unsupported');
    await tap('Load');
    expect(screen.getByText('unavailable')).toBeInTheDocument();
  });
});

describe('outside the testing environment', () => {
  const env = (globalThis as any).lynxTestingEnv;

  afterEach(() => {
    (globalThis as any).lynxTestingEnv = env;
  });

  it('says what is missing', () => {
    (globalThis as any).lynxTestingEnv = undefined;
    expect(() => setReminders([])).toThrow(
      "setReminders() needs the testing library's environment",
    );
  });
});
