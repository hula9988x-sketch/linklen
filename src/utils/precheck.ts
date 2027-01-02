import { api } from '../api.ts';

export interface PrecheckProgress {
  current: number;
  total: number;
  ready: number;
  notReady: number;
}

export async function runPrecheckInChunks(params: {
  siteIds: number[];
  chunkSize?: number;
  mode?: 'auto' | 'ai' | 'local';
  shouldStop?: () => boolean;
  onProgress?: (progress: PrecheckProgress) => void;
  onChunkRefresh?: () => Promise<void>;
}): Promise<{
  checked: number;
  total: number;
  ready: number;
  notReady: number;
  aiCount: number;
  stopped: boolean;
}> {
  const uniqueIds = Array.from(new Set(params.siteIds));
  const total = uniqueIds.length;
  const chunkSize = params.chunkSize ?? 20;
  let checked = 0;
  let ready = 0;
  let notReady = 0;
  let aiCount = 0;
  let stopped = false;

  params.onProgress?.({ current: 0, total, ready: 0, notReady: 0 });

  for (let i = 0; i < total; i += chunkSize) {
    if (params.shouldStop?.()) {
      stopped = true;
      break;
    }
    const batchIds = uniqueIds.slice(i, i + chunkSize);
    const res = await api.precheckSites({
      siteIds: batchIds,
      mode: params.mode ?? 'auto',
    });
    checked += res.checkedCount;
    ready += res.readyCount;
    notReady += res.notReadyCount;
    aiCount += res.aiCount;
    params.onProgress?.({ current: checked, total, ready, notReady });
    if (params.onChunkRefresh && ((i / chunkSize) % 2 === 1 || i + chunkSize >= total)) {
      await params.onChunkRefresh();
    }
  }

  return { checked, total, ready, notReady, aiCount, stopped };
}
