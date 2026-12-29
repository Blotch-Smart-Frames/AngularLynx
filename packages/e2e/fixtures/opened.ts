import { HttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { LYNX_ELEMENTS } from '@blotch/angular-lynx';
import { filter, map, switchMap } from 'rxjs';

/**
 * The page a tap on something of the app's own opens: a shortcut, a
 * notification or a push whose route is `/opened?by=<name>`. It shows the name,
 * and makes a request that says it. No page links here.
 *
 * On Android the harness sends the app what each tap sends, and reads the
 * requests in the server's log (src/native/private-taps.ts).
 */
@Component({
  selector: 'app-opened',
  imports: [LYNX_ELEMENTS],
  template: `
    <view
      style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 999; display: flex; flex-direction: column; background-color: white; padding-top: calc(env(safe-area-inset-top) + 16px); padding-left: 16px; padding-right: 16px;"
    >
      <text flatten="false">Opened: {{ by() }}</text>
    </view>
  `,
})
export class OpenedRoute {
  readonly #http = inject(HttpClient);
  readonly #by = inject(ActivatedRoute).queryParamMap.pipe(
    map((params) => params.get('by')),
    filter((by) => by !== null),
  );
  readonly by = toSignal(this.#by, { initialValue: 'nothing' });

  constructor() {
    this.#by
      .pipe(
        switchMap((by) =>
          this.#http.get(`http://localhost:3210/e2e-echo?opened=${by}`),
        ),
        takeUntilDestroyed(),
      )
      .subscribe();
  }
}
