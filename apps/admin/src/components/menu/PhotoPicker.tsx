import { MAX_IMAGE_BYTES } from '@dine/shared';
import { useState } from 'react';
import { uploadImage } from '../../lib/api';
import { Icon } from '../icons';
import { DishArt } from '../ui';

/** Photo slot: shows the photo or the plate art, uploads on pick. */
export function PhotoPicker(props: {
  name: string;
  imageUrl: string | null;
  onChange: (url: string | null) => void;
  onError: (msg: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [uploading, setUploading] = useState(false);

  async function pick(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_IMAGE_BYTES) return props.onError('Photos must be 2 MB or smaller');
    setUploading(true);
    props.onBusy(true);
    try {
      props.onChange((await uploadImage(file)).url);
    } catch (err) {
      props.onError((err as Error).message);
    } finally {
      setUploading(false);
      props.onBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-4">
      <DishArt
        name={props.name || 'new dish'}
        imageUrl={props.imageUrl}
        className="size-24 shrink-0 rounded-2xl"
        plate="size-16"
      />
      <div className="space-y-2">
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-line bg-white px-4 py-2 text-sm font-semibold transition hover:bg-sand">
          <Icon name="image" size={16} />
          {uploading ? 'Uploading…' : props.imageUrl ? 'Change photo' : 'Upload photo'}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => void pick(e.target.files?.[0])}
          />
        </label>
        {props.imageUrl ? (
          <button
            type="button"
            onClick={() => props.onChange(null)}
            className="block text-xs font-semibold text-muted hover:text-red-600"
          >
            Remove photo
          </button>
        ) : (
          <p className="text-xs text-muted">JPG, PNG or WebP, up to 2 MB</p>
        )}
      </div>
    </div>
  );
}
