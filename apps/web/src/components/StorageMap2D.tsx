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
  bucket: '#e7e3d8',
  meta: '#eab308',
  overflow: '#f59e0b',
  list: '#10b981',
  hash: '#fb923c',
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
      <div className="relative aspect-[15/11] w-full overflow-hidden rounded-xl border border-white/[0.08] bg-[#0e0d0c] p-2">
        <svg viewBox={`0 0 ${width} ${depth}`} className="h-full w-full">
          <rect x={0} y={0} width={width} height={depth} fill="#141210" />
          {/* 3 Solid Walls */}
          <rect x={0} y={0} width={width} height={1} fill="#292524" />
          <rect x={0} y={0} width={1} height={depth} fill="#292524" />
          <rect x={width - 1} y={0} width={1} height={depth} fill="#292524" />
          {/* Open South Wall */}
          <line
            x1={1}
            y1={depth - 0.12}
            x2={width - 1}
            y2={depth - 0.12}
            stroke="#ef4444"
            strokeWidth={0.1}
            strokeDasharray="0.4 0.3"
          />
          <text
            x={width / 2}
            y={depth - 0.35}
            textAnchor="middle"
            fill="#9b9286"
            fontSize={0.44}
            fontFamily="monospace"
          >
            OPEN WALL · POINT X
          </text>

          {/* Containers */}
          {blueprint.containers.map((spec) => {
            const snap = containerMap.get(spec.id);
            const relX = spec.pos.x - origin.x;
            const relZ = spec.pos.z - origin.z;
            const isSelected = selectedContainerId === spec.id;
            const fill = ROLE_COLOR[spec.role] ?? '#78716c';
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
                  fillOpacity={used > 0 ? 0.9 : 0.28}
                  stroke={isSelected ? '#ef4444' : fill}
                  strokeWidth={isSelected ? 0.14 : 0.06}
                />
                <text
                  x={relX + 0.5}
                  y={relZ + 0.62}
                  textAnchor="middle"
                  fill="#0c0b0a"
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
              const colors = ['#ef4444', '#10b981', '#f59e0b'];
              return (
                <g key={w.id}>
                  <circle
                    cx={rx}
                    cy={rz}
                    r={0.42}
                    fill={colors[idx % colors.length]}
                    stroke="#faf7f2"
                    strokeWidth={0.07}
                  />
                  <text
                    x={rx}
                    y={rz + 0.13}
                    textAnchor="middle"
                    fill="#0c0b0a"
                    fontSize={0.34}
                    fontWeight="bold"
                    fontFamily="monospace"
                  >
                    {idx + 1}
                  </text>
                </g>
              );
            })}
        </svg>
      </div>

      {/* Compact container rows */}
      <div className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.07] bg-black/25 font-mono text-[11px]">
        {containers.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => onSelectContainer(c.id)}
            className={`flex w-full items-center justify-between px-3 py-1.5 text-left transition ${
              selectedContainerId === c.id
                ? 'bg-white/10 text-[#f5f0e8]'
                : 'text-[#b8afa4] hover:bg-white/[0.05]'
            }`}
          >
            <span className="truncate">{c.label}</span>
            <span className="ml-2 shrink-0 text-[10px] text-[#78716c]">
              {c.usedSlots}/27
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
