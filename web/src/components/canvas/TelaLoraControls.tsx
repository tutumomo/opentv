import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { CanvasNode, ModelDescriptor } from '@shared/types';
import { api } from '@/api/client';
import { useI18n } from '@/store/useI18n';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiRefreshLine from 'open-design-ui/icons/refresh-line';
import { Button } from 'open-design-ui';

interface TelaLoraItem {
  name: string;
  relativePath: string;
  fullPath: string;
  source: 'tela' | 'comfyui' | 'custom';
  sizeMb: number;
}

const MAX_VISIBLE_MATCHES = 60;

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
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [query, setQuery] = useState('');

  const isLocalMediaNode =
    (node.type === 'image' || node.type === 'video') &&
    (model?.providerKind === 'local-video' || node.data.providerId === 'local-minimax-h3');

  const currentLora = typeof node.data.lora === 'string' ? node.data.lora : '';

  useEffect(() => {
    const matched = loras.find((item) => item.fullPath === currentLora);
    setQuery(matched ? matched.relativePath : currentLora);
  }, [currentLora, loras]);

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

  const filteredLoras = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return loras.slice(0, MAX_VISIBLE_MATCHES);
    const out: TelaLoraItem[] = [];
    for (const item of loras) {
      const haystack = `${item.relativePath} ${item.fullPath}`.toLowerCase();
      if (terms.every((term) => haystack.includes(term))) {
        out.push(item);
        if (out.length >= MAX_VISIBLE_MATCHES) break;
      }
    }
    return out;
  }, [loras, query]);

  if (!isLocalMediaNode) return null;

  const selectLora = (fullPath: string, displayLabel?: string) => {
    setQuery(displayLabel ?? fullPath);
    setDropdownOpen(false);
    updateNode(node.id, {
      lora: fullPath || undefined,
      ...(fullPath && node.data.loraStrength === undefined ? { loraStrength: 1 } : {}),
    });
  };

  return (
    <>
      <div className="otv-form-row" style={{ alignItems: 'flex-start' }}>
        <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)', paddingTop: 'var(--od-space-6)' }}>{t.telaLora.lora}</span>
        <div style={{ flex: 1, minWidth: 0, position: 'relative' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-4)' }}>
            <input
              type="text"
              className="otv-input"
              style={{ flex: 1, minWidth: 0 }}
              placeholder={t.telaLora.searchPlaceholder}
              value={query}
              onFocus={() => setDropdownOpen(true)}
              onBlur={() => {
                // Delay closing so click on a filtered item fires before unmount.
                setTimeout(() => setDropdownOpen(false), 150);
              }}
              onChange={(e) => {
                const val = e.target.value;
                setQuery(val);
                setDropdownOpen(true);
                updateNode(node.id, {
                  lora: val.trim() || undefined,
                  ...(val.trim() && node.data.loraStrength === undefined ? { loraStrength: 1 } : {}),
                });
              }}
            />
            {Boolean(query || currentLora) && (
              <Button
                type="button"
                variant="plain"
                size="xs"
                title={t.telaLora.clear}
                aria-label={t.telaLora.clear}
                onClick={() => selectLora('', '')}
              >
                <RiCloseLine size={12} aria-hidden="true" />
              </Button>
            )}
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

          {dropdownOpen && (
            <div
              role="listbox"
              style={{
                position: 'absolute',
                top: '100%',
                left: 0,
                right: 0,
                marginTop: 'var(--od-space-4)',
                maxHeight: 200,
                overflowY: 'auto',
                zIndex: 40,
                background: 'var(--od-raised)',
                border: '1px solid var(--od-border)',
                borderRadius: 'var(--od-radius-md)',
                padding: 'var(--od-space-4)',
              }}
            >
              {filteredLoras.length === 0 ? (
                <div className="otv-muted" style={{ fontSize: 'var(--od-text-xs)', padding: 'var(--od-space-6)' }}>
                  {t.telaLora.noMatches}
                </div>
              ) : (
                filteredLoras.map((item) => {
                  const active = item.fullPath === currentLora;
                  return (
                    <Button
                      key={item.fullPath}
                      type="button"
                      variant={active ? 'secondary' : 'plain'}
                      size="xs"
                      role="option"
                      aria-selected={active}
                      title={item.fullPath}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        selectLora(item.fullPath, item.relativePath);
                      }}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 'var(--od-space-8)',
                        width: '100%',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.relativePath}
                      </span>
                      <span className="otv-muted" style={{ flexShrink: 0 }}>
                        {item.sizeMb} MB
                      </span>
                    </Button>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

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
