import React from 'react';
import type { CapacitySnapshot } from '@redisnt/shared';
import { CREW } from '@/lib/crew';

const HOURS = 24;
const FACE = 28;

/** A bot's face, cut out of its skin: the head at (8, 8) with the hat layer from (40, 8) on top. */
function CrewFace({ skin, color }: { skin: string; color: string }) {
  const sheet = `url(/mc-assets/entity/${skin}.png)`;
  const scale = FACE / 8;
  return (
    <span
      className="block shrink-0"
      style={{
        width: FACE,
        height: FACE,
        backgroundColor: color,
        backgroundImage: `${sheet}, ${sheet}`,
        backgroundSize: `${64 * scale}px ${64 * scale}px`,
        backgroundPosition: `${-40 * scale}px ${-8 * scale}px, ${-8 * scale}px ${-8 * scale}px`,
        imageRendering: 'pixelated'
      }}
    />
  );
}

/** Small squares in rows of four, so rooms and hours read as the same kind of block. */
function Blocks({ total, colorOf }: { total: number; colorOf: (index: number) => string }) {
  return (
    <div
      className="grid grid-flow-col gap-[2px]"
      style={{ gridTemplateRows: 'repeat(4, 5.5px)', gridAutoColumns: '5.5px', height: FACE }}
    >
      {Array.from({ length: total }, (_, index) => (
        <span key={index} className={colorOf(index)} />
      ))}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2.5">
      <div aria-hidden="true">{children}</div>
      <span className="text-xs text-[#b8afa4]">{label}</span>
    </div>
  );
}

/** What a visitor gets: a crew, a room of their own, and a day to use it. */
export function LandingFacts({ capacity }: { capacity: CapacitySnapshot | null }) {
  const rooms = capacity?.maxDatabases ?? 0;
  const taken = capacity ? rooms - capacity.availableSlots : 0;
  const crew = CREW.slice(0, 3);

  return (
    <div className="mt-10 flex flex-wrap items-start justify-center gap-x-10 gap-y-6">
      <Fact label={`${crew[0].name}, ${crew[1].name} and ${crew[2].name} run it`}>
        <div className="flex gap-1.5">
          {crew.map((member) => (
            <CrewFace key={member.name} skin={member.skin} color={member.color} />
          ))}
        </div>
      </Fact>

      {capacity && rooms <= 128 && (
        <Fact label={`${capacity.availableSlots} of ${rooms} rooms free`}>
          <Blocks
            total={rooms}
            colorOf={(index) =>
              index < taken ? 'bg-amber-400' : index === taken ? 'animate-pulse bg-red-500' : 'bg-white/20'
            }
          />
        </Fact>
      )}

      <Fact label="Yours for 24 hours">
        <Blocks total={HOURS} colorOf={() => 'bg-emerald-400/70'} />
      </Fact>
    </div>
  );
}
