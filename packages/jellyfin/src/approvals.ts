import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import type { Approvals } from './policy.ts';

const norm = (id: string) => id.replaceAll('-', '').toLowerCase();

/** Why a media source cannot be fetched without the server refreshing it or starting ffmpeg. */
export function directPlayBlocker(source: NonNullable<BaseItemDto['MediaSources']>[number]): string | undefined {
  if (!source.Id) return 'no media source id';
  if (source.Protocol !== 'File' || source.IsRemote) return 'not a local file';
  if (!source.Path || /\.strm$/i.test(source.Path)) return 'a .strm link, which the server would re-probe';
  if (source.VideoType !== 'VideoFile') return 'a disc image or folder, which needs ffmpeg';
  if (source.IsInfiniteStream || source.RequiresOpening) return 'a live stream';
  if (!source.MediaStreams?.some((s) => s.Type === 'Video')) {
    return 'no known video stream, so the server would re-probe it';
  }
  return undefined;
}

/** Remembers which media and images are safe to fetch, judged from item data already read. */
export class ApprovalRegistry implements Approvals {
  readonly #media = new Set<string>();
  readonly #images = new Set<string>();

  learn(items: readonly BaseItemDto[]): void {
    for (const item of items) {
      if (!item.Id) continue;
      for (const source of item.MediaSources ?? []) {
        const key = `${norm(item.Id)}/${norm(source.Id ?? '')}`;
        if (directPlayBlocker(source) === undefined) this.#media.add(key);
        else this.#media.delete(key);
      }
      // The server computes a blur hash only once an image is stored locally.
      for (const [type, hashes] of Object.entries(item.ImageBlurHashes ?? {})) {
        for (const tag of Object.keys(hashes ?? {})) this.#images.add(this.#imageKey(item.Id, type, tag));
      }
    }
  }

  #imageKey(itemId: string, type: string, tag: string): string {
    return `${norm(itemId)}/${type.toLowerCase()}/${tag}`;
  }
  directPlay(itemId: string, mediaSourceId: string): boolean {
    return this.#media.has(`${norm(itemId)}/${norm(mediaSourceId)}`);
  }
  image(itemId: string, imageType: string, tag: string): boolean {
    return this.#images.has(this.#imageKey(itemId, imageType, tag));
  }
}
