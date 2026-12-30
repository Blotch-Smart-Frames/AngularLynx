/**
 * `changes` in rendered specs: each service that reads the person's data
 * emits when a spec gives the person other data, as the phone does when they
 * edit it in the app that keeps it.
 */

import { Component, inject } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxAppleHome,
  LynxAppleMusic,
  LynxCalendar,
  LynxContacts,
  LynxHealth,
  LynxNowPlaying,
  LynxPhotoAlbums,
  LynxReminders,
} from '@blotch/angular-lynx';
import type { Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  addContact,
  render,
  setActivityRings,
  setAppleHomePermission,
  setAppleMusicPermission,
  setCalendarEvents,
  setCalendarPermission,
  setCalendars,
  setContactsPermission,
  setHealthPermission,
  setHealthReadings,
  setHealthRefused,
  setHomeAccessories,
  setHomes,
  setNowPlaying,
  setNowPlayingItem,
  setNowPlayingPermission,
  setPhotoAlbums,
  setPhotoAlbumsPermission,
  setReminderLists,
  setReminders,
  setRemindersPermission,
  setSleepStages,
  setWorkouts,
  waitForUpdate,
} from './index.js';

@Component({
  selector: 'life-card',
  imports: [LYNX_ELEMENTS],
  template: `<text>Life</text>`,
})
class Life {
  static last: Life;
  readonly reminders = inject(LynxReminders);
  readonly calendar = inject(LynxCalendar);
  readonly contacts = inject(LynxContacts);
  readonly photos = inject(LynxPhotoAlbums);
  readonly music = inject(LynxAppleMusic);
  readonly nowPlaying = inject(LynxNowPlaying);
  readonly home = inject(LynxAppleHome);
  readonly health = inject(LynxHealth);

  constructor() {
    Life.last = this;
  }
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await waitForUpdate();
};

const DAY = { start: new Date(2026, 11, 24), end: new Date(2026, 11, 25) };

describe('changes in specs', () => {
  it.each<
    [
      name: string,
      allow: () => void,
      changes: (life: Life) => Observable<void>,
      edits: readonly (() => void)[],
    ]
  >([
    [
      'LynxReminders',
      () => setRemindersPermission('granted'),
      (life) => life.reminders.changes,
      [
        () => setReminders([{ title: 'Buy milk' }]),
        () => setReminderLists([{ title: 'Work' }]),
      ],
    ],
    [
      'LynxCalendar',
      () => setCalendarPermission('full'),
      (life) => life.calendar.changes,
      [
        () => setCalendarEvents([{ title: 'Standup', ...DAY }]),
        () => setCalendars([{ title: 'Work' }]),
      ],
    ],
    [
      'LynxContacts',
      () => setContactsPermission('granted'),
      (life) => life.contacts.changes,
      [() => addContact({ name: 'Ada' })],
    ],
    [
      'LynxPhotoAlbums',
      () => setPhotoAlbumsPermission('limited'),
      (life) => life.photos.changes,
      [() => setPhotoAlbums([{ title: 'Holiday' }])],
    ],
    [
      'LynxAppleMusic',
      () => setAppleMusicPermission('granted'),
      (life) => life.music.changes,
      [
        () => setNowPlaying({ title: 'Clair de Lune' }),
        () => setNowPlaying(null),
      ],
    ],
    [
      'LynxNowPlaying',
      () => setNowPlayingPermission('granted'),
      (life) => life.nowPlaying.changes,
      [
        () => setNowPlayingItem({ title: 'Clair de Lune' }),
        () => setNowPlayingItem(null),
      ],
    ],
    [
      'LynxAppleHome',
      () => setAppleHomePermission('granted'),
      (life) => life.home.changes,
      [
        () => setHomes([{ name: 'Cabin' }]),
        () => setHomeAccessories([{ name: 'Lamp' }]),
      ],
    ],
    [
      'LynxHealth',
      () => setHealthPermission('asked'),
      (life) =>
        life.health.changes(['steps', 'sleep', 'activityRings', 'workouts']),
      [
        () => setHealthReadings('steps', [{ ...DAY, value: 1 }]),
        () => setSleepStages([]),
        () => setActivityRings([]),
        () => setWorkouts([]),
      ],
    ],
  ])('%s emits after each edit, until it ends', async (_, allow, of, edits) => {
    allow();
    await render(Life);
    await settle();
    const next = vi.fn();
    const subscription = of(Life.last).subscribe(next);
    await settle();
    for (const [index, edit] of edits.entries()) {
      edit();
      await settle();
      expect(next).toHaveBeenCalledTimes(index + 1);
    }
    subscription.unsubscribe();
    await settle();
    edits[0]!();
    await settle();
    expect(next).toHaveBeenCalledTimes(edits.length);
  });

  it('emits only for the Health data it watches, and only with permission', async () => {
    setHealthPermission('asked');
    await render(Life);
    await settle();
    const next = vi.fn();
    Life.last.health.changes(['sleep']).subscribe(next);
    Life.last.reminders.changes.subscribe(next);
    await settle();
    setHealthReadings('steps', []);
    // Nobody has asked for the reminders yet.
    setReminders([{ title: 'Buy milk' }]);
    await settle();
    expect(next).not.toHaveBeenCalled();
    await Life.last.reminders.requestPermission();
    await settle();
    setReminders([]);
    await settle();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('LynxHealth emits nothing until the person has been asked about all of it', async () => {
    await render(Life);
    await settle();
    const { health } = Life.last;
    const next = vi.fn();
    health.changes(['steps', 'sleep']).subscribe(next);
    await health.requestPermission(['steps']);
    setHealthReadings('steps', [{ ...DAY, value: 1 }]);
    await settle();
    expect(next).not.toHaveBeenCalled();
    await health.requestPermission(['sleep']);
    setHealthReadings('steps', [{ ...DAY, value: 2 }]);
    await settle();
    expect(next).toHaveBeenCalledOnce();
  });

  it('LynxHealth emits when the person refuses what they allowed, or allows it after all', async () => {
    await render(Life);
    await settle();
    const { health } = Life.last;
    const next = vi.fn();
    health.changes(['steps', 'sleep']).subscribe(next);
    // The watch reaches the phone.
    await settle();
    // Their first answer, which the app asked for.
    setHealthRefused(['steps', 'sleep']);
    await settle();
    expect(next).not.toHaveBeenCalled();

    setHealthRefused(['steps']);
    await settle();
    expect(next).toHaveBeenCalledOnce();
    // Nothing it watches changed.
    setHealthRefused(['steps', 'weight']);
    await settle();
    expect(next).toHaveBeenCalledOnce();
    setHealthRefused([]);
    await settle();
    expect(next).toHaveBeenCalledTimes(2);
    setHealthRefused(['sleep']);
    await settle();
    expect(next).toHaveBeenCalledTimes(3);
    // They've still been asked about it.
    await expect(health.permission(['steps'])).resolves.toBe('asked');
  });
});
