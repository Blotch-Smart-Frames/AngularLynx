import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  AppleMusicError,
  LynxAppleHome,
  LynxAppleMusic,
  CalendarError,
  ContactsError,
  type ContactSelection,
  LYNX_ELEMENTS,
  LynxCalendar,
  LynxContacts,
  LynxHealth,
  LynxNativeModule,
  LynxPhotoAlbums,
  LynxReminders,
  HealthError,
  PhotoAlbumsError,
  RemindersError,
} from '@blotch/angular-lynx';

/**
 * Why LynxHealth couldn't, for the page.
 */
const healthProblem = (error: unknown): string =>
  error instanceof HealthError
    ? `${error.code}, ${error.message}`
    : String(error);

/**
 * LynxContacts (issue #925), which native/contacts.yaml checks. "Pick
 * contact", "Pick phone" and "Pick email" open the system's picker, which
 * every app has, for a whole contact, one number or one address: the
 * "Contacts" line shows what was picked (the name, with how many numbers and
 * addresses for a contact, or the one value), `canceled`, or the
 * ContactsError's code. "Read contacts" reads the address book with
 * getAll(), which the app can because the harness sets angular.json's
 * `permissions.contacts`, and shows how many it read. Lynx Explorer has
 * neither module: `unavailable`.
 *
 * A page of its own, opened from the counter page's "Open contacts": the
 * other pages fill CI's 320x640 Android emulator screen below the counter
 * page, and the storage page, where these were, had them past its bottom
 * edge. The "Contacts" line has a row of its own, so a long number or
 * address doesn't push the buttons off the screen.
 *
 * "Open audio", beside "Read contacts", opens audio.ts, a page of its own
 * for the same reason.
 *
 * "Cal events" (issue #975), which native/calendar-events.yaml checks, reads
 * the person's calendar with LynxCalendar.events(), which asks for full
 * access, saves an event without the editor with saveEvent(), and reads
 * again to find it by the id saveEvent() resolved with: the app has both
 * because the harness sets angular.json's `permissions.calendar` and
 * `calendarWriteOnly`. It then reads only the calendar the event is in, as
 * calendars() lists it, and no calendar at all. It shows the permission, how
 * many events the first read found, `saved+found`, and `calendar chosen`
 * when the first of those reads found the event and the second found
 * nothing, or the CalendarError's code where a call failed. It's here rather than beside the storage page's "Calendar" for the
 * same reason as the contacts: there it was past the bottom of CI's Android
 * screen, and the line has a row of its own, as an error's code makes it
 * wrap.
 *
 * "Reminders", which native/reminders.yaml checks on iOS, reads the person's
 * lists and then their reminders with LynxReminders, which the app can because
 * the harness sets angular.json's `permissions.reminders`. It shows the
 * permission and how many of each it read, or the RemindersError's code where
 * a call failed.
 *
 * "Music", which native/apple-music.yaml checks on iOS, reads what the Music
 * app plays, what was played last and a song's artwork with LynxAppleMusic,
 * which the app can because the harness sets angular.json's
 * `permissions.appleMusic`. It shows the permission and what each found, or
 * the AppleMusicError's code where a call failed.
 *
 * "Albums", which native/photo-albums.yaml checks on iOS, reads the person's
 * albums, then the library's photos, and loads the newest at 64 pixels with
 * LynxPhotoAlbums, which the app can because the harness sets angular.json's
 * `permissions.photos`. It shows the permission and the size it loaded, or
 * the PhotoAlbumsError's code where a call failed.
 *
 * "Home", which native/apple-home.yaml checks on iOS, shows
 * LynxAppleHome.permission(), which the app has because the harness sets
 * angular.json's `permissions.appleHome`. It doesn't ask the person. The
 * permission starts `undetermined`, before the phone has answered, so
 * "module" shows what the native module itself answers: `missing` in a shell
 * without it.
 *
 * "Health", which native/health.yaml checks, shows what
 * LynxHealth.permission() resolves with, or the HealthError, which the app can
 * ask because the harness sets angular.json's `permissions.health`. It doesn't
 * ask the person. "Health data", which the flow taps only on Android, does:
 * it asks for the same data, and shows how much of each it read today and what
 * the person refused.
 */
@Component({
  selector: 'app-contacts',
  imports: [LYNX_ELEMENTS, RouterLink],
  template: `
    <view style="display: flex; flex-direction: row; margin-top: 16px;">
      <text flatten="false" (bindtap)="pick('contact')">Pick contact</text>
      <text flatten="false" style="margin-left: 16px;" (bindtap)="pick('phone')"
        >Pick phone</text
      >
      <text flatten="false" style="margin-left: 16px;" (bindtap)="pick('email')"
        >Pick email</text
      >
    </view>
    <view style="display: flex; flex-direction: row; margin-top: 8px;">
      <text flatten="false" (bindtap)="readAll()">Read contacts</text>
      <text flatten="false" style="margin-left: 16px;" routerLink="/audio"
        >Open audio</text
      >
    </view>
    <text flatten="false" style="margin-top: 8px;"
      >Contacts: {{ contacts() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="readAndSave()"
      >Cal events: {{ calendarEvents() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="readReminders()"
      >Reminders: {{ reminders() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="readMusic()"
      >Music: {{ music() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="readAlbums()"
      >Albums: {{ albums() }}</text
    >
    <text style="margin-top: 8px;"
      >Home: {{ home.permission() }}, module {{ homeModule() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="askHealth()"
      >Health: {{ health() }}</text
    >
    <text flatten="false" style="margin-top: 8px;" (bindtap)="readHealth()"
      >Health data: {{ healthData() }}</text
    >
  `,
})
export class ContactsRoute {
  readonly #contacts = inject(LynxContacts);
  readonly contacts = signal('tap');
  readonly #calendar = inject(LynxCalendar);
  readonly calendarEvents = signal('tap');
  readonly #reminders = inject(LynxReminders);
  readonly #music = inject(LynxAppleMusic);
  readonly music = signal('tap');
  readonly #albums = inject(LynxPhotoAlbums);
  readonly albums = signal('tap');
  readonly home = inject(LynxAppleHome);
  readonly homeModule = signal('…');
  readonly #health = inject(LynxHealth);
  readonly reminders = signal('tap');
  readonly health = signal('tap');
  readonly healthData = signal('tap');

  constructor() {
    const module = inject(LynxNativeModule).getNativeModule(
      'AngularLynxAppleHome',
    ) as
      | {
          permission(
            done: (answer: { permission: string }) => void,
          ): Promise<unknown>;
        }
      | undefined;
    module
      ?.permission(({ permission }) => this.homeModule.set(permission))
      .catch(() => this.homeModule.set('missing'));
  }

  pick(select: ContactSelection): void {
    this.contacts.set('…');
    this.#contacts.pick({ select }).then(
      (contact) => {
        if (!contact) {
          this.contacts.set('canceled');
        } else if (select === 'contact') {
          this.contacts.set(
            `${contact.name} ${contact.phones.length}p ${contact.emails.length}e`,
          );
        } else {
          this.contacts.set(
            `${contact.name} ${[...contact.phones, ...contact.emails].join(' ')}`,
          );
        }
      },
      (error: unknown) => this.#failed(error),
    );
  }

  readAll(): void {
    this.contacts.set('…');
    this.#contacts.getAll({ fields: ['birthday'] }).then(
      (all) => {
        const birthday = all.find(({ name }) => name === 'Kate Bell')?.birthday;
        this.contacts.set(
          `${all.length} read, ${this.#contacts.permission()}, Kate ${birthday ? `${birthday.month}/${birthday.day}` : 'without a birthday'}`,
        );
      },
      (error: unknown) => this.#failed(error),
    );
  }

  #failed(error: unknown): void {
    this.contacts.set(
      error instanceof ContactsError ? error.code : String(error),
    );
  }

  async readAndSave(): Promise<void> {
    this.calendarEvents.set('…');
    // Tomorrow, from its start, so the saved event is in the range.
    const start = new Date();
    start.setHours(24, 0, 0, 0);
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    let step = 'read';
    try {
      const before = await this.#calendar.events({ start, end });
      step = 'save';
      const id = await this.#calendar.saveEvent({
        title: 'E2E saved',
        start: new Date(start.getTime() + 10 * 60 * 60 * 1000),
        end: new Date(start.getTime() + 11 * 60 * 60 * 1000),
        notes: 'Saved without the editor',
      });
      step = 'read again';
      const after = await this.#calendar.events({ start, end });
      const saved = after.find(
        (event) => event.id === id && event.title === 'E2E saved',
      );
      step = 'calendars';
      const calendars = await this.#calendar.calendars();
      const its = calendars.find(
        (calendar) => calendar.id === saved?.calendarId,
      );
      // From its own calendar alone, which finds it, and from none, which
      // must not.
      step = 'read by calendar';
      const chosen = await this.#calendar.events({
        start,
        end,
        calendars: its ? [its.id] : [],
      });
      const none = await this.#calendar.events({ start, end, calendars: [] });
      const chose =
        none.length === 0 && chosen.some((event) => event.id === id);
      this.calendarEvents.set(
        `${this.#calendar.permission()}, read ${before.length}, saved+${saved ? 'found' : 'missing'}, calendar ${chose ? 'chosen' : 'not chosen'}`,
      );
    } catch (error) {
      this.calendarEvents.set(
        `${this.#calendar.permission()}, ${step}: ${error instanceof CalendarError ? error.code : String(error)}`,
      );
    }
  }

  async readMusic(): Promise<void> {
    this.music.set('…');
    let step = 'playing';
    try {
      const now = await this.#music.nowPlaying();
      step = 'played';
      const played = await this.#music.recentlyPlayed();
      step = 'artwork';
      const artwork = await this.#music.artwork(now?.track.id ?? '1');
      this.music.set(
        `${this.#music.permission()}, ${now ? 'playing' : 'nothing playing'}, ${played.length} played, ${artwork ? 'artwork' : 'no artwork'}`,
      );
    } catch (error) {
      this.music.set(
        `${this.#music.permission()}, ${step}: ${error instanceof AppleMusicError ? error.code : String(error)}`,
      );
    }
  }

  async readAlbums(): Promise<void> {
    this.albums.set('…');
    let step = 'albums';
    try {
      const [library] = await this.#albums.albums();
      step = 'photos';
      const [newest] = await this.#albums.photos({ album: library?.id });
      step = 'load';
      const loaded =
        newest && (await this.#albums.load(newest.id, { maxDimension: 64 }));
      this.albums.set(
        `${this.#albums.permission()}, ${library?.kind === 'recents' ? 'library first' : 'no library'}, ${loaded ? `loaded ${loaded.width}x${loaded.height}` : 'no photos'}`,
      );
    } catch (error) {
      this.albums.set(
        `${this.#albums.permission()}, ${step}: ${error instanceof PhotoAlbumsError ? error.code : String(error)}`,
      );
    }
  }

  async askHealth(): Promise<void> {
    this.health.set('…');
    this.health.set(
      await this.#health
        .permission(['steps', 'sleep', 'activityRings', 'workouts'])
        .catch(healthProblem),
    );
  }

  async readHealth(): Promise<void> {
    this.healthData.set('…');
    const data = [
      'steps',
      'sleep',
      'heartRateVariability',
      'workouts',
    ] as const;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const today = { start, end: new Date() };
    let step = 'ask';
    try {
      const permission = await this.#health.requestPermission(data);
      step = 'steps';
      const steps = await this.#health.readings({ metric: 'steps', ...today });
      step = 'variability';
      const variability = await this.#health.readings({
        metric: 'heartRateVariability',
        every: 'hour',
        ...today,
      });
      step = 'sleep';
      const sleep = await this.#health.sleep(today);
      step = 'workouts';
      const workouts = await this.#health.workouts(today);
      const refused = await this.#health.refused(data);
      step = 'history';
      const history = await this.#readHistory();
      this.healthData.set(
        `${permission}, read ${[steps, variability, sleep, workouts].map(({ length }) => length).join('/')}, refused ${refused?.length ?? 'unknown'}, history ${history}`,
      );
    } catch (error) {
      this.healthData.set(`${step}: ${healthProblem(error)}`);
    }
  }

  /**
   * How many days back the phone lets the app read, by a read of more, and
   * then of all it lets it.
   */
  async #readHistory(): Promise<string> {
    const day = 24 * 60 * 60 * 1000;
    const end = new Date();
    const read = (start: Date) =>
      this.#health.readings({ metric: 'steps', start, end });
    try {
      await read(new Date(end.getTime() - 3650 * day));
      return 'all';
    } catch (error) {
      if (!(error instanceof HealthError && error.readableFrom)) throw error;
      await read(error.readableFrom);
      const back = end.getTime() - error.readableFrom.getTime();
      return `${Math.round(back / day)} days`;
    }
  }

  async readReminders(): Promise<void> {
    this.reminders.set('…');
    let step = 'lists';
    try {
      const lists = await this.#reminders.lists();
      step = 'reminders';
      const due = await this.#reminders.reminders();
      this.reminders.set(
        `${this.#reminders.permission()}, ${lists.length} ${lists.length === 1 ? 'list' : 'lists'}, ${due.length} due`,
      );
    } catch (error) {
      this.reminders.set(
        `${this.#reminders.permission()}, ${step}: ${error instanceof RemindersError ? error.code : String(error)}`,
      );
    }
  }
}
