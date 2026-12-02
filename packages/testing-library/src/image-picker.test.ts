/**
 * LynxImagePicker in rendered specs (issues #305 and #919).
 *
 * There's no photo picker to tap through in a spec, so a spec either
 * provides a stand-in that resolves with the image it needs, or tells the
 * testing library's fake module what the person picks or takes. Until it
 * does, pick() has to reject, as it does in Lynx Explorer, rather than leave
 * the spec waiting.
 */

import { Component, Injector, inject, signal } from '@angular/core';
import {
  ImagePickerError,
  LYNX_ELEMENTS,
  LynxImagePicker,
} from '@blotch/angular-lynx';
import { describe, expect, it } from 'vitest';
import {
  failImagePicker,
  fireEvent,
  imagePickerRequests,
  render,
  screen,
  setPickedImage,
  setTakenPhoto,
  waitForUpdate,
} from './index.js';

/**
 * Waits until the relay's promises have settled and the view has caught up.
 */
const settle = async () => {
  for (let i = 0; i < 5; i++) await waitForUpdate();
};

@Component({
  selector: 'profile-picture',
  imports: [LYNX_ELEMENTS],
  template: `
    <view (bindtap)="change()"><text>Change picture</text></view>
    <view (bindtap)="source.set('camera'); change()"
      ><text>Take picture</text></view
    >
    <text>{{ status() }}</text>
  `,
})
class ProfilePicture {
  readonly #picker = inject(LynxImagePicker);
  readonly status = signal('No picture');

  readonly source = signal<'library' | 'camera'>('library');

  async change(): Promise<void> {
    try {
      const picked = await this.#picker.pick({
        source: this.source(),
        maxDimension: 1024,
      });
      if (!picked) {
        this.status.set('Kept the old picture');
        return;
      }
      const bytes = new Uint8Array(await picked.blob.arrayBuffer());
      this.status.set(`${picked.name}, ${picked.type}, ${bytes.length} bytes`);
    } catch (error) {
      this.status.set(
        error instanceof ImagePickerError ? `Error: ${error.code}` : 'Error',
      );
    }
  }
}

describe('LynxImagePicker under the testing library', () => {
  it('resolves with what a stand-in hands it', async () => {
    const picked = {
      blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff])], {
        type: 'image/jpeg',
      }),
      name: 'me.jpg',
      type: 'image/jpeg',
    };
    await render(ProfilePicture, {
      providers: [
        { provide: LynxImagePicker, useValue: { pick: async () => picked } },
      ],
    });

    fireEvent.tap(screen.getByText('Change picture'));
    await settle();

    expect(screen.getByText('me.jpg, image/jpeg, 3 bytes')).toBeInTheDocument();
  });

  it('resolves with null when the stand-in says the person closed it', async () => {
    await render(ProfilePicture, {
      providers: [
        { provide: LynxImagePicker, useValue: { pick: async () => null } },
      ],
    });

    fireEvent.tap(screen.getByText('Change picture'));
    await settle();

    expect(screen.getByText('Kept the old picture')).toBeInTheDocument();
  });

  // Until a spec says what the person picks, the fake module answers as
  // Lynx Explorer, which has none of the shells' modules, does.
  it('rejects with unavailable without a stand-in', async () => {
    await render(ProfilePicture);

    fireEvent.tap(screen.getByText('Change picture'));
    await settle();

    expect(screen.getByText('Error: unavailable')).toBeInTheDocument();
  });
});

describe("LynxImagePicker with the testing library's fake module", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);

  it('picks the image setPickedImage() gives, and says what the app asked for', async () => {
    await render(ProfilePicture);
    setPickedImage({ name: 'me.jpg', content: jpeg });

    fireEvent.tap(screen.getByText('Change picture'));
    await settle();

    expect(screen.getByText('me.jpg, image/jpeg, 3 bytes')).toBeInTheDocument();
    expect(imagePickerRequests()).toEqual([
      { source: 'library', maxDimension: 1024 },
    ]);
  });

  it('takes the photo setTakenPhoto() gives with the camera', async () => {
    await render(ProfilePicture);
    setPickedImage({ name: 'library.png', type: 'image/png', content: 'x' });
    setTakenPhoto({ name: 'IMG_20261129_142305.jpg', content: jpeg });

    fireEvent.tap(screen.getByText('Take picture'));
    await settle();

    expect(
      screen.getByText('IMG_20261129_142305.jpg, image/jpeg, 3 bytes'),
    ).toBeInTheDocument();
    expect(imagePickerRequests()).toEqual([
      { source: 'camera', maxDimension: 1024 },
    ]);
  });

  it('resolves with null when the person closes the camera', async () => {
    await render(ProfilePicture);
    setTakenPhoto(null);

    fireEvent.tap(screen.getByText('Take picture'));
    await settle();

    expect(screen.getByText('Kept the old picture')).toBeInTheDocument();
  });

  it('rejects with the code failImagePicker() gives, for the source it names', async () => {
    await render(ProfilePicture);
    setPickedImage({ name: 'me.jpg', content: jpeg });
    failImagePicker('denied', 'camera');

    fireEvent.tap(screen.getByText('Take picture'));
    await settle();
    expect(screen.getByText('Error: denied')).toBeInTheDocument();
  });

  it('fails both sources when failImagePicker() names none', async () => {
    await render(ProfilePicture);
    failImagePicker('failed');

    fireEvent.tap(screen.getByText('Change picture'));
    await settle();
    expect(screen.getByText('Error: failed')).toBeInTheDocument();
  });

  it('recovers nothing: no activity is recreated in a spec', async () => {
    const picker = Injector.create({ providers: [LynxImagePicker] }).get(
      LynxImagePicker,
    );
    setPickedImage({ name: 'me.jpg', content: jpeg });

    const recovered = picker.recover();
    await settle();

    await expect(recovered).resolves.toBeNull();
    expect(imagePickerRequests()).toEqual([]);
  });

  it('starts each test with nothing to pick and no requests', () => {
    expect(imagePickerRequests()).toEqual([]);
  });

  it('keeps the type it was given, and lists the quality asked for', async () => {
    const picker = Injector.create({ providers: [LynxImagePicker] }).get(
      LynxImagePicker,
    );
    setPickedImage({ name: 'a.png', type: 'image/png', content: 'x' });

    const picked = picker.pick({ quality: 0.5 });
    await settle();

    expect(await picked).toMatchObject({ name: 'a.png', type: 'image/png' });
    expect(imagePickerRequests()).toEqual([
      { source: 'library', quality: 0.5 },
    ]);
  });

  it('needs the environment', () => {
    const env = (globalThis as any).lynxTestingEnv;
    try {
      (globalThis as any).lynxTestingEnv = undefined;
      expect(() => setPickedImage(null)).toThrow(/setPickedImage\(\) needs/);
      expect(() => setTakenPhoto(null)).toThrow(/setTakenPhoto\(\) needs/);
      expect(() => failImagePicker('failed')).toThrow(
        /failImagePicker\(\) needs/,
      );
      expect(() => imagePickerRequests()).toThrow(
        /imagePickerRequests\(\) needs/,
      );
    } finally {
      (globalThis as any).lynxTestingEnv = env;
    }
  });
});
