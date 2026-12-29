import { useRef, useState } from "react";
import type { AppState, RoomCheck } from "../../../shared/types.ts";
import { ROOM_NAME_MAX, compareRooms, roomAnswer, sameRoom } from "../../../shared/rooms.ts";
import { signalQuality } from "../../../shared/signal.ts";
import { deleteRoom, runRoomCheck } from "../api.ts";
import { mbps, reply, timeAgo } from "../format.ts";
import { TableView, moment } from "./TimeChart.tsx";
import { Button, ErrorText, Section, TONE, cx, inputCls, linkCls, muted, rule, strong } from "./ui.tsx";

/** Smaller changes than this happen without anything having moved */
const CHANGE_DBM = 6;

/** The Wi-Fi in each room, measured by carrying this Mac around */
export function Rooms({
  networkId,
  checks,
  running,
  busy,
  offline,
  waiting,
  elsewhere,
}: {
  networkId: string;
  /** Latest first */
  checks: RoomCheck[];
  running: AppState["healthTest"];
  busy: boolean;
  offline: boolean;
  /** What has to finish first, if anything */
  waiting: string | null;
  elsewhere?: string;
}) {
  const [name, setName] = useState("");
  const [speed, setSpeed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const rooms = compareRooms(checks);
  const measuring = running === "room";

  const measure = () => {
    setErr(null);
    runRoomCheck(name, speed)
      .then(() => setName(""))
      .catch((e: Error) => setErr(e.message));
  };
  const remove = (room: string) => {
    setErr(null);
    deleteRoom(networkId, room).catch((e: Error) => setErr(e.message));
  };

  return (
    <Section id="rooms" title="Rooms">
      <div className="space-y-6">
        {rooms.length > 0 ? (
          <>
            <p className="max-w-2xl leading-6">{summary(rooms.map((r) => r.latest))}</p>
            <ul className={cx("max-w-2xl divide-y divide-slate-200 border-y dark:divide-slate-800", rule)}>
              {rooms.map((r) => (
                <Room
                  key={r.latest.room.toLowerCase()}
                  {...r}
                  onMeasureAgain={elsewhere ? undefined : () => {
                    setName(r.latest.room);
                    input.current?.focus();
                  }}
                  onDelete={() => remove(r.latest.room)}
                />
              ))}
            </ul>
            <RoomTable checks={checks} />
          </>
        ) : (
          <p>No rooms have been measured yet.</p>
        )}
        {err && <ErrorText>{err}</ErrorText>}
        <div role="status">
          {measuring && <p className={cx("font-medium", strong)}>Measuring this room. Keep your Mac where it is until it finishes.</p>}
        </div>
        {!elsewhere && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              measure();
            }}
          >
            <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
              <label className="min-w-0">
                <span className={cx("mb-1 block font-medium", strong)}>Room you’re in</span>
                <input ref={input} className={cx(inputCls, "w-56 max-w-full")} value={name} maxLength={ROOM_NAME_MAX} placeholder="Such as Kitchen" autoComplete="off" onChange={(e) => setName(e.target.value)} />
              </label>
              <Button type="submit" disabled={busy || offline || !name.trim()}>
                {measuring ? "Measuring…" : rooms.some((r) => sameRoom(r.latest.room, name.trim())) ? "Measure again" : "Measure this room"}
              </Button>
              <span role="status" className="py-2">
                {waiting}
              </span>
            </div>
            <label className="flex max-w-2xl cursor-pointer gap-3">
              <input type="checkbox" className="mt-1 size-4 shrink-0 accent-sky-600" checked={speed} onChange={(e) => setSpeed(e.target.checked)} />
              <span className="leading-6">Test internet speed too. Takes about 20 seconds more, connects to Apple’s servers, and can use several hundred megabytes or more.</span>
            </label>
          </form>
        )}
        <p className={cx("max-w-2xl leading-6", muted)}>
          {elsewhere
            ? `Connect to ${elsewhere} to measure its rooms.`
            : "Carry your Mac to a room, put it where you’d use it, and measure. It takes about 10 to 15 seconds. It reads the Wi-Fi signal and times replies from your router and from a public server run by Cloudflare or Google."}{" "}
          Phones and other devices have different antennas, so theirs may be weaker in the same spot.
        </p>
      </div>
    </Section>
  );
}

/** Takes rooms weakest first */
function summary(rooms: RoomCheck[]): string {
  const tones = rooms.map((r) => roomAnswer(r).tone);
  const bad = tones.filter((t) => t === "bad").length;
  const problems = bad
    ? `${bad} of ${rooms.length} ${rooms.length === 1 ? "room" : "rooms"} ${bad === 1 ? "has" : "have"} a Wi-Fi problem.`
    : tones.every((t) => t === "good")
      ? "The Wi-Fi works well everywhere you’ve measured."
      : "No room you’ve measured has a clear Wi-Fi problem, but not all of them are strong or could be judged.";
  const [weakest, strongest] = [rooms[0]!, rooms.at(-1)!];
  return weakest.signalDbm === strongest.signalDbm ? problems : `${problems} The signal is strongest in ${strongest.room} and weakest in ${weakest.room}.`;
}

const level = (dbm: number) => `${signalQuality(dbm)} (${dbm} dBm)`;

function Room({ latest: c, before, onMeasureAgain, onDelete }: { latest: RoomCheck; before: RoomCheck | null; onMeasureAgain?: () => void; onDelete: () => void }) {
  const [asking, setAsking] = useState(false);
  const answer = roomAnswer(c);
  const change = before ? c.signalDbm - before.signalDbm : 0;
  return (
    <li className="py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h3 className={cx("min-w-0 text-base font-medium break-words", strong)}>{c.room}</h3>
        <span className="tabular-nums">{level(c.signalDbm)}</span>
      </div>
      <p className={cx("mt-1 font-medium", TONE[answer.tone])}>{answer.title}</p>
      <p className="mt-1 leading-6">{answer.text}</p>
      <p className={cx("mt-2 leading-6", muted)}>
        Router {reply(c.quiet.router).toLowerCase()}, internet {reply(c.quiet.internet).toLowerCase()}
        {c.speed && `, ${mbps(c.speed.downMbps)} down and ${mbps(c.speed.upMbps)} up`}
        {c.band && `, on ${c.band}`}. Measured {timeAgo(c.at)}.
        {before && Math.abs(change) >= CHANGE_DBM && ` The signal is ${Math.abs(change)} dB ${change > 0 ? "stronger" : "weaker"} than the time before.`}
      </p>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
        {asking ? (
          <>
            <span className={strong}>Delete every check of {c.room}?</span>
            <button type="button" className="font-medium text-red-700 hover:text-red-900 dark:text-red-400 dark:hover:text-red-300" onClick={onDelete}>
              Delete
            </button>
            <button type="button" className={linkCls} onClick={() => setAsking(false)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            {onMeasureAgain && (
              <button type="button" className={linkCls} aria-label={`Measure ${c.room} again`} onClick={onMeasureAgain}>
                Measure again
              </button>
            )}
            <button type="button" className={linkCls} aria-label={`Delete ${c.room}`} onClick={() => setAsking(true)}>
              Delete
            </button>
          </>
        )}
      </div>
    </li>
  );
}

const RoomTable = ({ checks }: { checks: RoomCheck[] }) => (
  <TableView
    head={["Measured", "Room", "Signal", "Lowest", "Noise", "Band", "Router", "Internet", "Download", "Upload"]}
    rows={checks.map((c) => [
      moment(c.at),
      c.room,
      level(c.signalDbm),
      `${c.lowestDbm} dBm`,
      c.noiseDbm === null ? "Unknown" : `${c.noiseDbm} dBm`,
      c.band ?? "Unknown",
      reply(c.quiet.router),
      reply(c.quiet.internet),
      c.speed ? mbps(c.speed.downMbps) : "Not tested",
      c.speed ? mbps(c.speed.upMbps) : "Not tested",
    ])}
  />
);
