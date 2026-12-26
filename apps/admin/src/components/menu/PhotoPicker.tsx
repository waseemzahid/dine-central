import { DISH_PHOTOS, MAX_IMAGE_BYTES, dishPhotoUrl, suggestDishPhoto } from '@dine/shared';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { uploadImage } from '../../lib/api';
import { Icon } from '../icons';
import { DishArt, Modal } from '../ui';
import { tr } from '../../lib/i18n';

/** Photo slot: shows the photo or the plate art; upload one, or pick from the app's library. */
export function PhotoPicker(props: {
  name: string;
  imageUrl: string | null;
  onChange: (url: string | null) => void;
  onError: (msg: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [library, setLibrary] = useState(false);
  const suggested = props.imageUrl ? null : suggestDishPhoto(props.name);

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
          {uploading ? tr('Uploading…') : props.imageUrl ? tr('Change photo') : tr('Upload photo')}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => void pick(e.target.files?.[0])}
          />
        </label>{' '}
        <button
          type="button"
          onClick={() => setLibrary(true)}
          className="inline-flex items-center gap-2 rounded-full border border-line bg-white px-4 py-2 text-sm font-semibold transition hover:bg-sand"
        >
          <Icon name="layers" size={16} /> {tr('Photo library')}
        </button>
        {props.imageUrl ? (
          <button
            type="button"
            onClick={() => props.onChange(null)}
            className="block text-xs font-semibold text-muted hover:text-red-600"
          >
            {tr('Remove photo')}
          </button>
        ) : suggested ? (
          <button
            type="button"
            onClick={() => props.onChange(suggested)}
            className="flex items-center gap-2 text-xs font-semibold text-brand-600 hover:underline"
          >
            <img src={suggested} alt="" className="h-9 w-12 rounded-lg object-cover" />
            {tr('Use this photo')}
          </button>
        ) : (
          <p className="text-xs text-muted">{tr('JPG, PNG or WebP, up to 2 MB')}</p>
        )}
      </div>
      {library && (
        <PhotoLibrary
          onClose={() => setLibrary(false)}
          onPick={(url) => {
            props.onChange(url);
            setLibrary(false);
          }}
        />
      )}
    </div>
  );
}

/** Ready photos. The licences ask for the photographer's name, so it is always shown here. */
function PhotoLibrary(props: { onClose: () => void; onPick: (url: string) => void }) {
  const { onClose } = props;
  useEffect(() => {
    // Escape closes the library only, not the dish form under it with what was typed.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return createPortal(
    <Modal
      title={tr('Photo library')}
      subtitle={tr('Real food photos, free to use. Your own photos sell your dishes best.')}
      onClose={props.onClose}
      width="max-w-3xl"
    >
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
        {DISH_PHOTOS.map((p) => (
          <li key={p.slug}>
            <button
              type="button"
              onClick={() => props.onPick(dishPhotoUrl(p.slug))}
              className="block w-full rounded-2xl text-start outline-none focus-visible:ring-4 focus-visible:ring-brand-200"
            >
              <img
                src={dishPhotoUrl(p.slug)}
                alt=""
                loading="lazy"
                className="aspect-[4/3] w-full rounded-2xl object-cover transition hover:brightness-105"
              />
              <span className="mt-1.5 block text-sm font-bold">{tr(p.label)}</span>
            </button>
            <p className="truncate text-[11px] text-muted" title={p.title}>
              <a href={p.source} target="_blank" rel="noreferrer" className="hover:underline">
                {p.by}
              </a>
              {' · '}
              <a href={p.licenceUrl} target="_blank" rel="noreferrer" className="hover:underline">
                {p.licence}
              </a>
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-5 text-xs text-muted">
        {tr('Photos by the people named under them, cropped to fit, each under the licence shown.')}
      </p>
    </Modal>,
    document.body,
  );
}
