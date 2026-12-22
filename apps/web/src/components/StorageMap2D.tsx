'use client';

import React from 'react';
import type { ContainerSnapshot, RoomBlueprint, WorkerSnapshot } from '@redisnt/shared';

interface StorageMap2DProps {
  blueprint: RoomBlueprint;
  containers: ContainerSnapshot[];
  workers: WorkerSnapshot[];
  selectedContainerId: string | null;
  onSelectContainer: (containerId: string) => void;
}

const ROLE_COLOR: Record<string, string> = {
  bucket: '#06b6d4',
  meta: '#eab308',
  overflow: '#f59e0b',
  list: '#22c55e',
  hash: '#f97316',
  set: '#a855f7'
};

export function StorageMap2D({
  blueprint,
  containers,
  workers,
  selectedContainerId,
  onSelectContainer
}: StorageMap2DProps) {
  const { origin, width, depth } = blueprint;
  const containerMap = new Map(containers.map((c) => [c.id, c]));

  return (
    <div className="space-y-3">
      <div className="relative aspect-[15/11] w-full overflow-hidden rounded-lg border border-slate-800 bg-slate-950 p-2">
        <svg viewBox={`0 0 ${width} ${depth}`} className="h-full w-full">
          {/* Room floor grid */}
          <rect x={0} y={0} width={width} height={depth} fill="#0f172a" />
          {/* 3 Solid Walls (North, West, East) */}
          <rect x={0} y={0} width={width} height={1} fill="#334155" />
          <rect x={0} y={0} width={1} height={depth} fill="#334155" />
          <rect x={width - 1} y={0} width={1} height={depth} fill="#334155" />
          {/* Open South Wall dashed line */}
          <line
            x1={1}
            y1={depth - 0.1}
            x2={width - 1}
            y2={depth - 0.1}
            stroke="#38bdf8"
            strokeWidth={0.12}
            strokeDasharray="0.4 0.3"
          />
          <text
            x={width / 2}
            y={depth - 0.35}
            textAnchor="middle"
            fill="#38bdf8"
            fontSize={0.48}
            fontFamily="monospace"
          >
            OPEN WALL · POINT X CAMERA VIEW
          </text>

          {/* Containers */}
          {blueprint.containers.map((spec) => {
            const snap = containerMap.get(spec.id);
            const relX = spec.pos.x - origin.x;
            const relZ = spec.pos.z - origin.z;
            const isSelected = selectedContainerId === spec.id;
            const fill = ROLE_COLOR[spec.role] ?? '#64748b';
            const used = snap?.usedSlots ?? 0;

            return (
              <g
                key={spec.id}
                className="cursor-pointer"
                onClick={() => onSelectContainer(spec.id)}
              >
                <rect
                  x={relX + 0.08}
                  y={relZ + 0.08}
                  width={0.84}
                  height={0.84}
                  rx={spec.blockKind === 'barrel' ? 0.25 : 0.1}
                  fill={fill}
                  fillOpacity={used > 0 ? 0.9 : 0.35}
                  stroke={isSelected ? '#ffffff' : fill}
                  strokeWidth={isSelected ? 0.14 : 0.06}
                />
                <text
                  x={relX + 0.5}
                  y={relZ + 0.62}
                  textAnchor="middle"
                  fill="#020617"
                  fontSize={0.36}
                  fontWeight="bold"
                  fontFamily="monospace"
                >
                  {used}
                </text>
              </g>
            );
          })}

          {/* Live Workers */}
          {workers
            .filter((w) => w.status !== 'disconnected')
            .map((w, idx) => {
              const rx = w.pos.x - origin.x;
              const rz = w.pos.z - origin.z;
              const colors = ['#06b6d4', '#10b981', '#f59e0b'];
              return (
                <g key={w.id}>
                  <circle
                    cx={rx}
                    cy={rz}
                    r={0.36}
                    fill={colors[idx % colors.length]}
                    stroke="#ffffff"
                    strokeWidth={0.08}
                  />
                  <text
                    x={rx}
                    y={rz - 0.5}
                    textAnchor="middle"
                    fill="#f8fafc"
                    fontSize={0.36}
                    fontFamily="monospace"
                  >
                    W{idx + 1}
                  </text>
                </g>
              );
            })}
        </svg>
      </div>

      {/* Container List Summary */}
      <div className="grid grid-cols-2 gap-1.5 text-xs">
        {containers.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => onSelectContainer(c.id)}
            className={`flex items-center justify-between rounded-md border px-2.5 py-1.5 text-left font-mono transition ${
              selectedContainerId === c.id
                ? 'border-cyan-400 bg-slate-800'
                : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
            }`}
          >
            <span className="truncate text-slate-200">{c.label}</span>
            <span className="ml-2 shrink-0 text-[11px] text-slate-400">{c.usedSlots}/27</span>
          </button>
        ))}
      </div>
    </div>
  );
}
