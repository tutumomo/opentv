import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFallbackOptimizedPrompt,
  buildOptimizeSystemPrompt,
  optimizeNodePrompt,
  resolveTranslateTargetLang,
  translateNodePrompt,
} from '../server/prompt-optimizer.ts';
import { getDefaultNodeDimensions } from '../shared/canvas-graph.ts';
import { getEmptyMediaNodeLayout } from '../shared/media-node-layout.ts';
import { getModelPresentation } from '../shared/model-presentation.ts';
import {
  IMAGE_SCENARIO_PRESETS,
  IMAGE_SCENARIO_SECTIONS,
  applyImageScenarioToPrompt,
} from '../shared/image-scenarios.ts';
import { CURATED_MODELS } from '../shared/model-presets.ts';

describe('prompt-optimizer', () => {
  it('builds scenario-specific system prompts for every node type', () => {
    const imgSys = buildOptimizeSystemPrompt({
      prompt: '赛博长安夜景',
      nodeType: 'image',
      mode: 'text-to-image',
      aspectRatio: '16:9',
      locale: 'zh-CN',
      styleHints: ['赛博朋克'],
    });
    assert.match(imgSys, /影视级文生图/);
    assert.match(imgSys, /16:9/);
    assert.match(imgSys, /赛博朋克/);

    const vidSys = buildOptimizeSystemPrompt({
      prompt: 'Slow dolly in on neon street',
      nodeType: 'video',
      mode: 'first-last-frame',
      locale: 'en-US',
    });
    assert.match(vidSys, /First-to-last frame/);

    const musicSys = buildOptimizeSystemPrompt({
      prompt: '紧张悬疑电子配乐',
      nodeType: 'audio',
      mode: 'text-to-music',
      locale: 'zh-CN',
    });
    assert.match(musicSys, /背景配乐/);

    const sfxSys = buildOptimizeSystemPrompt({
      prompt: 'Rain on metal roof',
      nodeType: 'audio',
      mode: 'text-to-sfx',
      locale: 'en-US',
    });
    assert.match(sfxSys, /Sound effects/);

    const stageSys = buildOptimizeSystemPrompt({
      prompt: '审讯室双人对峙',
      nodeType: 'stage3d',
      locale: 'zh-CN',
    });
    assert.match(stageSys, /3D 虚拟片场/);
  });

  it('uses LLM when available, strips wrapping quotes, and preserves @mentions', async () => {
    const res = await optimizeNodePrompt(
      {
        async generateText() {
          return {
            text: '“雨夜朱雀大街霓虹流光，电影级缓慢推镜跟拍，湿润青石板倒映全息灯笼。”',
            model: 'test-llm',
          };
        },
      },
      {
        prompt: '@图1 剑客站在雨夜街头',
        nodeType: 'video',
        mode: 'image-to-video',
        locale: 'zh-CN',
      },
    );

    assert.equal(res.source, 'llm');
    assert.equal(res.model, 'test-llm');
    assert.ok(res.optimizedPrompt.includes('@图1'), 'must preserve @mention token');
    assert.ok(!res.optimizedPrompt.startsWith('“'), 'must strip wrapping quotes');
  });

  it('falls back cleanly when provider is unavailable or throws', async () => {
    const res = await optimizeNodePrompt(
      {
        async generateText() {
          throw new Error('No text provider configured');
        },
      },
      {
        prompt: '@角色A 站在古风亭台下',
        nodeType: 'image',
        mode: 'text-to-image',
        locale: 'zh-CN',
      },
    );

    assert.equal(res.source, 'local');
    assert.ok(res.optimizedPrompt.includes('@角色A'));
    assert.ok(res.optimizedPrompt.length > '@角色A 站在古风亭台下'.length);
  });

  it('uses generous default node dimensions for 16:9 and content nodes', () => {
    assert.equal(getDefaultNodeDimensions('image', '16:9').width, 520);
    assert.equal(getDefaultNodeDimensions('video', '16:9').width, 520);
    assert.equal(getDefaultNodeDimensions('stage3d').width, 424);
    assert.ok(getDefaultNodeDimensions('text').width >= 360);
    assert.ok(getDefaultNodeDimensions('director').width >= 420);
  });

  it('preserves bracketed @[...] mentions during optimize and translate', async () => {
    const optRes = await optimizeNodePrompt(
      {
        async generateText() {
          return {
            text: 'Slow cinematic push-in across rain-slicked street.',
            model: 'test-llm',
          };
        },
      },
      {
        prompt: '@[20261215-221809] 让画面缓缓推进',
        nodeType: 'video',
        mode: 'image-to-video',
        locale: 'zh-CN',
      },
    );
    assert.ok(optRes.optimizedPrompt.includes('@[20261215-221809]'));

    const trRes = await translateNodePrompt(
      {
        async generateText() {
          return {
            text: '@[20261215-221809] Slowly push the camera forward through the misty courtyard.',
            model: 'test-llm',
          };
        },
      },
      {
        prompt: '@[20261215-221809] 镜头缓缓推进穿过雾气庭院。',
        nodeType: 'video',
      },
    );
    assert.equal(trRes.source, 'llm');
    assert.equal(trRes.targetLang, 'en');
    assert.ok(trRes.translatedPrompt.includes('@[20261215-221809]'));

    const unavailableRes = await translateNodePrompt(null, {
      prompt: 'A quiet winter lake at dusk',
    });
    assert.equal(unavailableRes.source, 'unavailable');
    assert.equal(unavailableRes.targetLang, 'zh');
  });

  it('uses horizontal rectangle for empty image node and square for empty video node', () => {
    const emptyImg = getEmptyMediaNodeLayout('image');
    const emptyVid = getEmptyMediaNodeLayout('video');
    assert.equal(emptyImg.width, 420);
    assert.equal(emptyImg.cssAspect, '16 / 10');
    assert.equal(emptyVid.width, 320);
    assert.equal(emptyVid.cssAspect, '1 / 1');
  });

  it('provides tags, ETA seconds, audio & transparent metadata for models', () => {
    const gptImage26 = CURATED_MODELS.find((m) => m.id.includes('gpt-image-2.6'))!;
    assert.ok(gptImage26);
    const gptMeta = getModelPresentation(gptImage26);
    assert.ok(gptMeta.estimatedSeconds > 0);
    assert.equal(gptMeta.supportsTransparentBg, true);
    assert.ok(gptMeta.tags.length > 0);

    const seedream55Meta = getModelPresentation({
      id: 'opendesign:seedream-5.5',
      name: 'Seedream 5.5',
      displayName: 'Seedream 5.5',
      providerId: 'opendesign',
      providerKind: 'opendesign-account',
      modality: 'image',
      categories: ['TEXT-TO-IMAGE'],
      costTier: 'standard',
    });
    assert.equal(seedream55Meta.supportsTransparentBg, true);
    assert.equal(seedream55Meta.etaLabel, '20s');

    const happywan = CURATED_MODELS.find((m) => m.id.includes('happywan'))!;
    assert.ok(happywan);
    const happywanMeta = getModelPresentation(happywan);
    assert.equal(happywanMeta.audioCapability, 'toggle');
    assert.match(happywanMeta.etaLabel, /^\d+s$/);
  });

  it('exposes all 15 image scenario presets across 4 sections and composes prompt safely', () => {
    assert.equal(IMAGE_SCENARIO_SECTIONS.length, 4);
    assert.equal(IMAGE_SCENARIO_PRESETS.length, 15);
    const composed = applyImageScenarioToPrompt(
      'cyberpunk heroine',
      'character-3-view',
      'transparent',
    );
    assert.match(composed, /character turnaround reference sheet/i);
    assert.match(composed, /cyberpunk heroine/);
    assert.match(composed, /transparent background/i);
  });

  it('does not duplicate fallback suffix when applied twice', () => {
    const input = { prompt: '少年仰望银河', nodeType: 'video' as const, locale: 'zh-CN' };
    const once = buildFallbackOptimizedPrompt(input);
    const twice = buildFallbackOptimizedPrompt({ ...input, prompt: once });
    assert.equal(twice, once);
  });

  it('accepts zh-TW, zh-CN, ja, en, zh in resolveTranslateTargetLang', () => {
    assert.equal(resolveTranslateTargetLang('中文提示词', 'ja'), 'ja');
    assert.equal(resolveTranslateTargetLang('中文提示词', 'zh-TW'), 'zh-TW');
    assert.equal(resolveTranslateTargetLang('English prompt', 'zh-CN'), 'zh-CN');
    assert.equal(resolveTranslateTargetLang('中文提示词'), 'en');
    assert.equal(resolveTranslateTargetLang('English prompt'), 'zh');
  });
});
