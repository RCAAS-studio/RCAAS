'use client';

import { useEffect, useState } from 'react';
import type { EditorApi, ViewerState } from '@/@types/app.types';
import { Viewer } from '@/features/tour/Viewer';
import { hydrateScenes, limitTour } from '@/features/scene/scenes';
import { setPicture } from '@/features/scene/sceneDoc';
import { setUiConfig } from '@/lib/uiConfig';

type Stage = 'loading' | 'ready' | 'missing' | 'error';
const noop = () => {};

export default function TourGateFixture() {
  const [stage, setStage] = useState<Stage>('loading');
  const [touch, setTouch] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    hydrateScenes([{ id: 'synthetic-lobby', title: 'Synthetic lobby' }]);
    limitTour(['synthetic-lobby'], 'synthetic-lobby');
    setPicture('synthetic-lobby', '/api/synthetic-cover.png');
    setUiConfig({ brand: 'Fixture hotel', accent: '#b08d57', enquiries: true, hotspots: false });
    setTouch(matchMedia('(pointer: coarse)').matches);
    Object.assign(window, { setTourStage: setStage });
    setLoaded(true);
  }, []);
  if (!loaded) return null;
  const state: ViewerState = {
    activeId: 'synthetic-lobby', activeName: 'Synthetic lobby', tagline: '',
    loading: stage === 'loading', progress: 0.42, ready: stage === 'ready',
    failed: stage === 'missing' || stage === 'error', failReason: stage === 'missing' || stage === 'error' ? stage : null,
    retry: () => setStage('loading'), unitScale: 1, flying: false, viewpoints: [],
    select: noop, selectKeepingView: noop, playViewport: noop, stopFly: noop, flyReset: noop, arrive: noop,
    editor: {} as EditorApi,
  };
  return <Viewer state={state} isTouch={touch} previewOnly={new URLSearchParams(location.search).get('preview') === 'site'} />;
}
