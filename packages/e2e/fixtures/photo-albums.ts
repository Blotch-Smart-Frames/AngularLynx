import { Component, inject, signal } from '@angular/core';
import {
  LYNX_ELEMENTS,
  LynxPhotoAlbums,
  PhotoAlbumsError,
} from '@blotch/angular-lynx';

/**
 * LynxPhotoAlbums, which native/photo-albums.yaml checks, and which the app
 * can use because the harness sets angular.json's `permissions.photos`
 * (addPhotoAlbums in src/scaffold.ts). "Albums" reads the person's albums,
 * then the library's photos, and loads the newest at 64 pixels. It then loads
 * an id that is another app's address on Android, which has to be no photo.
 * It shows the permission, the size it loaded and what the other id gave, or
 * the PhotoAlbumsError's code where a call failed.
 *
 * A page of its own, opened from the audio page's "Open albums": the contacts
 * page, where this was, has its last lines past the bottom of CI's 320x640
 * Android emulator screen.
 */
@Component({
  selector: 'app-photo-albums',
  imports: [LYNX_ELEMENTS],
  template: `
    <text flatten="false" style="margin-top: 16px;" (bindtap)="readAlbums()"
      >Albums: {{ albums() }}</text
    >
  `,
})
export class PhotoAlbumsRoute {
  readonly #albums = inject(LynxPhotoAlbums);
  readonly albums = signal('tap');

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
      const other = await this.#albums
        .load('content://com.android.contacts/contacts/1')
        .then(
          () => 'loaded',
          (error: unknown) =>
            error instanceof PhotoAlbumsError ? error.code : String(error),
        );
      this.albums.set(
        `${this.#albums.permission()}, ${library?.kind === 'recents' ? 'library first' : 'no library'}, ${loaded ? `loaded ${loaded.width}x${loaded.height}` : 'no photos'}, other id ${other}`,
      );
    } catch (error) {
      this.albums.set(
        `${this.#albums.permission()}, ${step}: ${error instanceof PhotoAlbumsError ? error.code : String(error)}`,
      );
    }
  }
}
