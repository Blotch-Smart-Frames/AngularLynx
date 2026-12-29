/**
 * LynxCalendar in rendered specs (issue #926).
 *
 * There's no system editor in a spec, so the setup file gives the
 * environment a calendar module that keeps the events the app opens the
 * editor with, for calendarEvents(), and closes it when the spec calls
 * answerCalendarSheet() or failCalendarSheet(). The answers go through the
 * background thread, as the shells' do.
 */

import { Component, inject, signal } from '@angular/core';
import {
  CalendarError,
  LYNX_ELEMENTS,
  LynxCalendar,
} from '@blotch/angular-lynx';
import { afterEach, describe, expect, it } from 'vitest';
import {
  answerCalendarSheet,
  calendarEvents,
  failCalendarSheet,
  fireEvent,
  render,
  savedCalendarEvents,
  screen,
  setCalendarEvents,
  setCalendarPermission,
  setCalendars,
  waitForUpdate,
} from './index.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

const START = new Date(2026, 11, 24, 18, 30);
const END = new Date(2026, 11, 24, 20, 0);

@Component({
  selector: 'booking-confirmed',
  imports: [LYNX_ELEMENTS],
  template: `
    <view (bindtap)="add()"><text>Add to calendar</text></view>
    <text>{{ status() }}</text>
  `,
})
class BookingConfirmed {
  readonly #calendar = inject(LynxCalendar);
  readonly status = signal('Not added');

  async add(): Promise<void> {
    this.status.set('Adding');
    try {
      const result = await this.#calendar.addEvent({
        title: 'Table for 2',
        start: START,
        end: END,
        location: '1 Main St',
      });
      this.status.set(`Result: ${result}`);
    } catch (error) {
      this.status.set(
        error instanceof CalendarError
          ? `Error: ${error.code}, ${error.message}`
          : 'Error',
      );
    }
  }
}

describe('LynxCalendar under the testing library', () => {
  it('keeps the editor open, with the event, until the spec answers it', async () => {
    await render(BookingConfirmed);
    expect(calendarEvents()).toEqual([]);

    fireEvent.tap(screen.getByText('Add to calendar'));
    await settle();
    expect(screen.getByText('Adding')).toBeInTheDocument();
    expect(calendarEvents()).toEqual([
      {
        title: 'Table for 2',
        start: START,
        end: END,
        allDay: false,
        location: '1 Main St',
      },
    ]);

    answerCalendarSheet();
    await settle();
    expect(screen.getByText('Result: saved')).toBeInTheDocument();
  });

  it('closes the editor at once with an answer queued before it opened', async () => {
    await render(BookingConfirmed);
    answerCalendarSheet('canceled');

    fireEvent.tap(screen.getByText('Add to calendar'));
    await settle();

    expect(screen.getByText('Result: canceled')).toBeInTheDocument();
  });

  it('rejects with the CalendarError a spec fails the editor with', async () => {
    await render(BookingConfirmed);
    failCalendarSheet('unavailable', 'Needs iOS 17.');

    fireEvent.tap(screen.getByText('Add to calendar'));
    await settle();

    expect(
      screen.getByText('Error: unavailable, Needs iOS 17.'),
    ).toBeInTheDocument();
  });

  it('fails a second editor while one is open, as the shells do', async () => {
    const { componentRef } = await render(BookingConfirmed);
    const calendar = componentRef.injector.get(LynxCalendar);
    const event = { title: 'Notes only', start: START, end: END, notes: 'x' };
    const first = calendar.addEvent(event);
    const second = calendar
      .addEvent(event)
      .catch((error: CalendarError) => error);
    await settle();

    expect(await second).toMatchObject({
      code: 'failed',
      message: 'The event editor is already open.',
    });
    failCalendarSheet('failed');
    await expect(first).rejects.toMatchObject({ code: 'failed' });
    expect(calendarEvents()).toEqual([
      {
        title: 'Notes only',
        start: START,
        end: END,
        allDay: false,
        notes: 'x',
      },
    ]);
  });

  it('starts each test with no events', () => {
    expect(calendarEvents()).toEqual([]);
  });

  describe('outside the environment', () => {
    let env: unknown;
    afterEach(() => {
      (globalThis as any).lynxTestingEnv = env;
    });

    it('says the setup file is missing', () => {
      env = (globalThis as any).lynxTestingEnv;
      (globalThis as any).lynxTestingEnv = undefined;

      expect(() => answerCalendarSheet()).toThrowError(
        /answerCalendarSheet\(\) needs the testing library/,
      );
      expect(() => calendarEvents()).toThrowError(
        /calendarEvents\(\) needs the testing library/,
      );
    });
  });
});

@Component({
  selector: 'day-planner',
  imports: [LYNX_ELEMENTS],
  template: `
    <text>Permission: {{ calendar.permission() }}</text>
    <view (bindtap)="ask('writeOnly')"><text>Allow saving</text></view>
    <view (bindtap)="ask('full')"><text>Allow reading</text></view>
    <view (bindtap)="read()"><text>Read the day</text></view>
    <view (bindtap)="save()"><text>Save the ticket</text></view>
    <view (bindtap)="list()"><text>List the calendars</text></view>
    <view (bindtap)="read(['work'])"><text>Read work</text></view>
    <text>{{ status() }}</text>
  `,
})
class DayPlanner {
  readonly calendar = inject(LynxCalendar);
  readonly status = signal('Idle');

  async ask(access: 'full' | 'writeOnly'): Promise<void> {
    this.status.set(`Asked: ${await this.calendar.requestPermission(access)}`);
  }

  async list(): Promise<void> {
    try {
      const calendars = await this.calendar.calendars();
      this.status.set(
        `Calendars: ${calendars.map(({ id, title, color }) => `${id} ${title} ${color ?? 'none'}`).join(', ')}`,
      );
    } catch (error) {
      this.status.set(`Error: ${(error as CalendarError).code}`);
    }
  }

  async read(calendars?: readonly string[]): Promise<void> {
    try {
      const events = await this.calendar.events({
        start: new Date(2026, 11, 24),
        end: new Date(2026, 11, 25),
        ...(calendars && { calendars }),
      });
      this.status.set(
        `Events: ${events.map((event) => `${event.id} ${event.title}`).join(', ')}`,
      );
    } catch (error) {
      this.status.set(`Error: ${(error as CalendarError).code}`);
    }
  }

  async save(): Promise<void> {
    try {
      const id = await this.calendar.saveEvent({
        title: 'Concert',
        start: START,
        end: END,
        location: 'Town Hall',
        notes: 'Row F',
      });
      this.status.set(`Saved: ${id}`);
    } catch (error) {
      this.status.set(`Error: ${(error as CalendarError).code}`);
    }
  }
}

describe("LynxCalendar's calendar access under the testing library", () => {
  it('starts undetermined, and the person allows what the app asks for', async () => {
    await render(DayPlanner);
    await settle();
    expect(screen.getByText('Permission: undetermined')).toBeInTheDocument();

    fireEvent.tap(screen.getByText('Allow saving'));
    await settle();
    expect(screen.getByText('Asked: writeOnly')).toBeInTheDocument();

    // iOS 17 asks an app with write-only access again, for full access.
    fireEvent.tap(screen.getByText('Allow reading'));
    await settle();
    expect(screen.getByText('Asked: full')).toBeInTheDocument();
    expect(screen.getByText('Permission: full')).toBeInTheDocument();
  });

  it('reads the events that overlap the range, with their ids', async () => {
    setCalendarEvents([
      {
        title: 'Dentist',
        start: new Date(2026, 11, 24, 9),
        end: new Date(2026, 11, 24, 10),
      },
      {
        id: 'xmas',
        title: 'Christmas',
        start: new Date(2026, 11, 25),
        end: new Date(2026, 11, 26),
        allDay: true,
      },
      {
        id: 'eve',
        title: 'Eve',
        start: new Date(2026, 11, 23, 12),
        end: new Date(2026, 11, 24, 1),
        location: 'Home',
        notes: 'Bring wine',
      },
    ]);
    await render(DayPlanner);
    fireEvent.tap(screen.getByText('Read the day'));
    await settle();
    expect(
      screen.getByText('Events: eve Eve, event-1 Dentist'),
    ).toBeInTheDocument();
    expect(screen.getByText('Permission: full')).toBeInTheDocument();
  });

  it('lists the calendars, and reads only the ones named', async () => {
    await render(DayPlanner);
    fireEvent.tap(screen.getByText('List the calendars'));
    await settle();
    expect(
      screen.getByText('Calendars: calendar-1 Calendar none'),
    ).toBeInTheDocument();

    setCalendars([
      { title: 'Home', color: '#ff9500' },
      { id: 'work', title: 'Work' },
    ]);
    const day = {
      start: new Date(2026, 11, 24, 9),
      end: new Date(2026, 11, 24, 10),
    };
    setCalendarEvents([
      // Without a calendar, it's in the first.
      { title: 'Dentist', ...day },
      { title: 'Standup', ...day, calendarId: 'work' },
    ]);
    fireEvent.tap(screen.getByText('List the calendars'));
    await settle();
    expect(
      screen.getByText('Calendars: calendar-1 Home #ff9500, work Work none'),
    ).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Read work'));
    await settle();
    expect(screen.getByText('Events: event-2 Standup')).toBeInTheDocument();
  });

  it('gives a calendar an id none of the others has', async () => {
    setCalendars([
      { title: 'Home' },
      { id: 'calendar-1', title: 'Work' },
      { title: 'Family' },
    ]);
    await render(DayPlanner);
    fireEvent.tap(screen.getByText('List the calendars'));
    await settle();
    expect(
      screen.getByText(
        'Calendars: calendar-2 Home none, calendar-1 Work none, calendar-3 Family none',
      ),
    ).toBeInTheDocument();
  });

  it('reads no event of a calendar the person removed, though the app names it', async () => {
    const day = {
      start: new Date(2026, 11, 24, 9),
      end: new Date(2026, 11, 24, 10),
    };
    setCalendars([]);
    setCalendarEvents([
      { title: 'Dentist', ...day },
      { title: 'Standup', ...day, calendarId: 'work' },
    ]);
    await render(DayPlanner);
    fireEvent.tap(screen.getByText('Read work'));
    await settle();
    expect(screen.getByText('Events:')).toBeInTheDocument();
  });

  it('refuses the calendars where it refuses the events', async () => {
    await render(DayPlanner);
    for (const [permission, code] of [
      ['denied', 'permission-denied'],
      ['unsupported', 'unavailable'],
    ] as const) {
      setCalendarPermission(permission);
      fireEvent.tap(screen.getByText('List the calendars'));
      await settle();
      expect(screen.getByText(`Error: ${code}`)).toBeInTheDocument();
    }
  });

  it('finds an all-day event on any part of its days, as the shells do', async () => {
    // One day, from midnight to midnight, as an app may give it: the read
    // still finds it, as it does an afternoon's read of that day.
    setCalendarEvents([
      {
        title: 'Holiday',
        start: new Date(2026, 11, 24),
        end: new Date(2026, 11, 24),
        allDay: true,
      },
    ]);
    await render(DayPlanner);
    fireEvent.tap(screen.getByText('Read the day'));
    await settle();
    expect(screen.getByText('Events: event-1 Holiday')).toBeInTheDocument();
  });

  it("doesn't give an event an id a spec gave another", async () => {
    setCalendarEvents([
      {
        id: 'event-1',
        title: 'Dentist',
        start: new Date(2026, 11, 24, 9),
        end: new Date(2026, 11, 24, 10),
      },
      {
        title: 'Lunch',
        start: new Date(2026, 11, 24, 12),
        end: new Date(2026, 11, 24, 13),
      },
    ]);
    setCalendarPermission('full');
    await render(DayPlanner);
    fireEvent.tap(screen.getByText('Save the ticket'));
    await settle();
    expect(screen.getByText('Saved: event-3')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Read the day'));
    await settle();
    expect(
      screen.getByText(
        'Events: event-1 Dentist, event-2 Lunch, event-3 Concert',
      ),
    ).toBeInTheDocument();
  });

  it('saves an event, which the calendar then holds, and lists it', async () => {
    setCalendarPermission('writeOnly');
    await render(DayPlanner);
    fireEvent.tap(screen.getByText('Save the ticket'));
    await settle();
    expect(screen.getByText('Saved: event-1')).toBeInTheDocument();
    // Saving doesn't turn write-only access into full access.
    expect(screen.getByText('Permission: writeOnly')).toBeInTheDocument();
    expect(savedCalendarEvents()).toEqual([
      {
        id: 'event-1',
        title: 'Concert',
        start: START,
        end: END,
        allDay: false,
        location: 'Town Hall',
        notes: 'Row F',
      },
    ]);

    fireEvent.tap(screen.getByText('Read the day'));
    await settle();
    expect(screen.getByText('Events: event-1 Concert')).toBeInTheDocument();
  });

  it('asks a person who has not answered when the app saves, and they allow it', async () => {
    await render(DayPlanner);
    fireEvent.tap(screen.getByText('Save the ticket'));
    await settle();
    expect(screen.getByText('Saved: event-1')).toBeInTheDocument();
    expect(screen.getByText('Permission: full')).toBeInTheDocument();
  });

  it('refuses a person who said no, and an app without the permission', async () => {
    setCalendarPermission('denied');
    await render(DayPlanner);
    await settle();
    expect(screen.getByText('Permission: denied')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Save the ticket'));
    await settle();
    expect(screen.getByText('Error: permission-denied')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Read the day'));
    await settle();
    expect(screen.getByText('Error: permission-denied')).toBeInTheDocument();
    expect(savedCalendarEvents()).toEqual([]);
  });

  it('is unsupported as an app without a calendar permission', async () => {
    setCalendarPermission('unsupported');
    await render(DayPlanner);
    await settle();
    expect(screen.getByText('Permission: unsupported')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Allow reading'));
    await settle();
    expect(screen.getByText('Asked: unsupported')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Save the ticket'));
    await settle();
    expect(screen.getByText('Error: unavailable')).toBeInTheDocument();
    fireEvent.tap(screen.getByText('Read the day'));
    await settle();
    expect(screen.getByText('Error: unavailable')).toBeInTheDocument();
  });

  it('refuses reading to an app the person allowed only saving, once they turn down full access', async () => {
    setCalendarPermission('writeOnly');
    await render(DayPlanner);
    // The fake's person allows full access when asked; a refusal is one
    // the spec sets.
    setCalendarPermission('denied');
    fireEvent.tap(screen.getByText('Read the day'));
    await settle();
    expect(screen.getByText('Error: permission-denied')).toBeInTheDocument();
  });

  it('starts each test with no events and nothing saved', () => {
    expect(savedCalendarEvents()).toEqual([]);
  });
});
