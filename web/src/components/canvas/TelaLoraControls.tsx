import React, { useCallback, useEffect, useState } from 'react';
import type { CanvasNode, ModelDescriptor } from '@shared/types';
import { api } from '@/api/client';
import { useI18n } from '@/store/useI18n';
import RiRefreshLine from 'open-design-ui/icons/refresh-line';
import { Button } from 'open-design-ui';

interface TelaLoraItem {
  name: string;
  relativePath: string;
  fullPath: string;
  source: 'tela' | 'comfyui' | 'custom';
  sizeMb: number;
}

const CUSTOM_OPTION = '__custom__';

export function TelaLoraControls({
  node,
  model,
  updateNode,
}: {
  node: CanvasNode;
  model: ModelDescriptor | undefined;
  updateNode: (nodeId: string, patch: Partial<CanvasNode['data']>) => void;
}) {
  const t = useI18n();
  const [loras, setLoras] = useState<TelaLoraItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [customMode, setCustomMode] = useState(false);

  const isLocalMediaNode =
    (node.type === 'image' || node.type === 'video') &&
    (model?.providerKind === 'local-video' || node.data.providerId === 'local-minimax-h3');

  const refreshLoras = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getTelaLoras();
      setLoras(res.loras ?? []);
    } catch {
      // fail-open: manual LoRA path input still works if scanning fails
      setLoras([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isLocalMediaNode) return;
    void refreshLoras();
  }, [isLocalMediaNode, refreshLoras]);

  if (!isLocalMediaNode) return null;

  const currentLora = typeof node.data.lora === 'string' ? node.data.lora : '';
  const matchesDiscovered = Boolean(
    currentLora && loras.some((item) => item.fullPath === currentLora || item.relativePath === currentLora),
  );
  const showCustomInput = customMode || (Boolean(currentLora) && !matchesDiscovered);
  const selectValue = showCustomInput ? CUSTOM_OPTION : currentLora;

  return (
    <>
      <div className="otv-form-row">
        <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>{t.telaLora.lora}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-4)', flex: 1, minWidth: 0 }}>
          <select
            className="otv-input"
            style={{ flex: 1, minWidth: 0 }}
            value={selectValue}
            onChange={(e) => {
              const val = e.target.value;
              if (val === CUSTOM_OPTION) {
                setCustomMode(true);
                return;
              }
              setCustomMode(false);
              updateNode(node.id, {
                lora: val || undefined,
                ...(val && node.data.loraStrength === undefined ? { loraStrength: 1 } : {}),
              });
            }}
          >
            <option value="">{t.telaLora.none}</option>
            {loras.map((item) => (
              <option key={item.fullPath} value={item.fullPath} title={item.fullPath}>
                {item.relativePath} ({item.sizeMb} MB)
              </option>
            ))}
            <option value={CUSTOM_OPTION}>{t.telaLora.custom}</option>
          </select>
          <Button
            type="button"
            variant="plain"
            size="xs"
            loading={loading}
            title={t.telaLora.refresh}
            aria-label={t.telaLora.refresh}
            onClick={() => void refreshLoras()}
          >
            <RiRefreshLine size={12} aria-hidden="true" />
          </Button>
        </div>
      </div>

      {showCustomInput && (
        <div className="otv-form-row">
          <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }} />
          <input
            type="text"
            className="otv-input"
            style={{ flex: 1, minWidth: 0 }}
            placeholder={t.telaLora.customPlaceholder}
            value={currentLora}
            onChange={(e) => updateNode(node.id, { lora: e.target.value || undefined })}
          />
        </div>
      )}

      {Boolean(currentLora) && (
        <div className="otv-form-row">
          <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>{t.telaLora.strength}</span>
          <input
            type="number"
            className="otv-input"
            style={{ width: 116 }}
            min={0}
            max={2}
            step={0.05}
            value={node.data.loraStrength ?? 1}
            onChange={(e) =>
              updateNode(node.id, { loraStrength: e.target.value ? Number(e.target.value) : undefined })
            }
          />
        </div>
      )}

      <div className="otv-form-row">
        <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>{t.telaLora.steps}</span>
        <input
          type="number"
          className="otv-input"
          style={{ width: 116 }}
          min={1}
          max={100}
          step={1}
          placeholder="Auto"
          value={node.data.steps ?? ''}
          onChange={(e) =>
            updateNode(node.id, { steps: e.target.value ? Number(e.target.value) : undefined })
          }
        />
      </div>
    </>
  );
}
