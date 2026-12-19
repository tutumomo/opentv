import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { CanvasNode, ModelDescriptor } from '@shared/types';
import { api } from '@/api/client';
import { useI18n } from '@/store/useI18n';
import RiAddLine from 'open-design-ui/icons/add-line';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiRefreshLine from 'open-design-ui/icons/refresh-line';
import { Button } from 'open-design-ui';
import './tela-lora-controls.css';

interface TelaLoraItem {
  name: string;
  relativePath: string;
  fullPath: string;
  source: 'tela' | 'comfyui' | 'custom';
  sizeMb: number;
}

interface LoraRowSpec {
  path: string;
  strength?: number;
  trigger?: string;
}

const MAX_VISIBLE_MATCHES = 60;

function filterLoraItems(loras: TelaLoraItem[], query: string): TelaLoraItem[] {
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
}

function LoraRowEditor({
  row,
  index,
  canRemove,
  loras,
  loading,
  onChange,
  onRemove,
  onRefresh,
}: {
  row: LoraRowSpec;
  index: number;
  canRemove: boolean;
  loras: TelaLoraItem[];
  loading: boolean;
  onChange: (next: LoraRowSpec) => void;
  onRemove: () => void;
  onRefresh: () => void;
}) {
  const t = useI18n();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    const matched = loras.find((item) => item.fullPath === row.path);
    setQuery(matched ? matched.relativePath : row.path);
  }, [row.path, loras]);

  const filteredLoras = useMemo(() => filterLoraItems(loras, query), [loras, query]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)', flex: 1, minWidth: 0 }}>
      <div style={{ position: 'relative' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-4)' }}>
          <input
            type="text"
            className="otv-input"
            style={{ flex: 1, minWidth: 0 }}
            placeholder={t.telaLora.searchPlaceholder}
            value={query}
            onFocus={() => setDropdownOpen(true)}
            onBlur={() => setTimeout(() => setDropdownOpen(false), 150)}
            onChange={(e) => {
              const val = e.target.value;
              setQuery(val);
              setDropdownOpen(true);
              onChange({
                ...row,
                path: val.trim(),
                strength: row.strength ?? (val.trim() ? 1 : undefined),
              });
            }}
          />
          {(Boolean(query || row.path) || canRemove) && (
            <Button
              type="button"
              variant="plain"
              size="xs"
              title={t.telaLora.clear}
              aria-label={t.telaLora.clear}
              onClick={onRemove}
            >
              <RiCloseLine size={12} aria-hidden="true" />
            </Button>
          )}
          {index === 0 && (
            <Button
              type="button"
              variant="plain"
              size="xs"
              loading={loading}
              title={t.telaLora.refresh}
              aria-label={t.telaLora.refresh}
              onClick={onRefresh}
            >
              <RiRefreshLine size={12} aria-hidden="true" />
            </Button>
          )}
        </div>

        {dropdownOpen && (
          <div
            role="listbox"
            style={{
              position: 'absolute',
              top: '100%',
              right: 0,
              left: 'auto',
              width: 'min(760px, 85vw)',
              marginTop: 'var(--od-space-4)',
              maxHeight: 360,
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
                const active = item.fullPath === row.path;
                return (
                  <div
                    key={item.fullPath}
                    role="option"
                    tabIndex={0}
                    aria-selected={active}
                    title={item.fullPath}
                    className={`otv-tela-lora-option${active ? ' is-active' : ''}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setQuery(item.relativePath);
                      setDropdownOpen(false);
                      onChange({
                        ...row,
                        path: item.fullPath,
                        strength: row.strength ?? 1,
                      });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setQuery(item.relativePath);
                        setDropdownOpen(false);
                        onChange({
                          ...row,
                          path: item.fullPath,
                          strength: row.strength ?? 1,
                        });
                      }
                    }}
                  >
                    <span className="otv-tela-lora-name">{item.relativePath}</span>
                    <span className="otv-tela-lora-size">{item.sizeMb} MB</span>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {Boolean(row.path) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-4)' }}>
          <input
            type="text"
            className="otv-input"
            style={{ flex: 1, minWidth: 0 }}
            placeholder={t.telaLora.triggerPlaceholder}
            value={row.trigger ?? ''}
            onChange={(e) => onChange({ ...row, trigger: e.target.value })}
          />
          <input
            type="number"
            className="otv-input"
            style={{ width: 68 }}
            min={0}
            max={2}
            step={0.05}
            title={t.telaLora.strength}
            aria-label={t.telaLora.strength}
            value={row.strength ?? 1}
            onChange={(e) =>
              onChange({ ...row, strength: e.target.value ? Number(e.target.value) : undefined })
            }
          />
        </div>
      )}
    </div>
  );
}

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

  const isLocalMediaNode =
    (node.type === 'image' || node.type === 'video') &&
    (model?.providerKind === 'local-video' || node.data.providerId === 'local-minimax-h3');

  const rows: LoraRowSpec[] = useMemo(() => {
    const rawList = Array.isArray(node.data.loras) ? (node.data.loras as LoraRowSpec[]) : undefined;
    if (rawList && rawList.length > 0) return rawList;
    const legacyPath = typeof node.data.lora === 'string' ? node.data.lora : '';
    if (legacyPath) {
      return [{ path: legacyPath, strength: typeof node.data.loraStrength === 'number' ? node.data.loraStrength : 1 }];
    }
    return [{ path: '', strength: 1, trigger: '' }];
  }, [node.data.loras, node.data.lora, node.data.loraStrength]);

  const commitRows = (nextRows: LoraRowSpec[]) => {
    const normalized = nextRows.length > 0 ? nextRows : [{ path: '', strength: 1, trigger: '' }];
    const nonEmpty = normalized.filter((r) => r.path.trim());
    updateNode(node.id, {
      loras: normalized,
      lora: nonEmpty[0]?.path || undefined,
      loraStrength: nonEmpty[0]?.strength,
    });
  };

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

  return (
    <>
      <div className="otv-form-row" style={{ alignItems: 'flex-start' }}>
        <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)', paddingTop: 'var(--od-space-6)' }}>{t.telaLora.lora}</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)', flex: 1, minWidth: 0 }}>
          {rows.map((row, idx) => (
            <LoraRowEditor
              key={idx}
              row={row}
              index={idx}
              canRemove={rows.length > 1}
              loras={loras}
              loading={loading}
              onRefresh={() => void refreshLoras()}
              onChange={(next) => {
                const copy = [...rows];
                copy[idx] = next;
                commitRows(copy);
              }}
              onRemove={() => {
                if (rows.length <= 1) {
                  updateNode(node.id, { loras: undefined, lora: undefined, loraStrength: undefined });
                } else {
                  commitRows(rows.filter((_, i) => i !== idx));
                }
              }}
            />
          ))}
          <div>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => commitRows([...rows, { path: '', strength: 1, trigger: '' }])}
            >
              <RiAddLine size={12} aria-hidden="true" />
              <span>{t.telaLora.add}</span>
            </Button>
          </div>
        </div>
      </div>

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
