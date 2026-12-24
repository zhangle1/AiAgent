type Node = { label: string; detail?: string };
type Target = Node & { via: string; reply?: string };
export type ReadingDiagramData = {
  type: "diagram";
  group: string;
  hub: Node;
  items: Target[];
  outside?: Node[];
  bridge?: string;
  note?: string;
};

const text = (value: unknown, max: number) => typeof value === "string" && !!value.trim() && value.length <= max;
const node = (value: unknown): value is Node => !!value && typeof value === "object" && "label" in value &&
  text(value.label, 32) && (!("detail" in value) || text(value.detail, 48));

export function validDiagram(value: ReadingDiagramData) {
  return text(value.group, 40) && node(value.hub) &&
    Array.isArray(value.items) && value.items.length >= 1 && value.items.length <= 3 &&
    value.items.every(item => node(item) && text(item.via, 24) && (item.reply === undefined || (value.items.length === 1 && text(item.reply, 24)))) &&
    (value.outside === undefined || (Array.isArray(value.outside) && value.outside.length >= 1 &&
      value.outside.length <= 2 && value.outside.every(node) && text(value.bridge, 36))) &&
    (value.note === undefined || text(value.note, 80));
}

const tones = {
  blue: "border-blue-400 bg-blue-50 text-blue-950",
  green: "border-emerald-500 bg-emerald-50 text-emerald-950",
  purple: "border-violet-400 bg-violet-50 text-violet-950",
};

function Box({ item, tone }: { item: Node; tone: keyof typeof tones }) {
  return <div className={"flex min-h-16 min-w-0 flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-3 text-center " + tones[tone]}>
    <strong className="text-[13px] font-semibold leading-5">{item.label}</strong>
    {item.detail && <span className="text-xs leading-4">{item.detail}</span>}
  </div>;
}

function Arrow({ label, reverse = false, centered = false }: { label: string; reverse?: boolean; centered?: boolean }) {
  const line = <div aria-hidden="true" className="relative h-px w-full bg-slate-500">
    <span className={"absolute -top-[3px] size-[7px] rotate-45 border-slate-500 " +
      (reverse ? "left-px border-b border-l" : "right-px border-r border-t")}/>
  </div>;
  return <div className="flex w-full flex-col gap-1 text-center text-[11px] leading-4 text-slate-700">
    {reverse && line}<span className="px-0.5">{label}</span>{!reverse && line}
    {centered && <span aria-hidden="true" className="invisible px-0.5">{label}</span>}
  </div>;
}

// Flow lines are relative to the grid, so labels can wrap without colliding on narrow screens.
export function ReadingDiagram({ diagram }: { diagram: ReadingDiagramData }) {
  const { hub, group, items, outside, bridge, note } = diagram;
  return <div className="text-xs">
    <div className="rounded-xl border border-dashed border-slate-400 bg-slate-50 px-2.5 py-3">
      <div className="mb-2.5 font-medium text-slate-600">{group}</div>
      <div className="grid grid-cols-[32%_1fr] items-stretch">
        <div className="relative flex flex-col justify-center">
          {outside && <div aria-hidden="true" className="absolute left-1/2 top-1/2 -bottom-[37px] w-px bg-slate-500"/>}
          <div className="relative"><Box item={hub} tone="blue"/></div>
        </div>
        <div className="grid auto-rows-fr">
          {items.map((item,i) => <div key={i} className={"grid items-center py-1.5 " + (items.length === 1 ? "grid-cols-[0_47%_1fr]" : "grid-cols-[14%_33%_1fr]")}>
            <div aria-hidden="true" className="relative h-full">
              {items.length > 1 && <div className={"absolute right-0 w-px bg-slate-500 " +
                (i === 0 ? "top-1/2 -bottom-1.5" : i === items.length-1 ? "-top-1.5 bottom-1/2" : "-inset-y-1.5")}/>}
              {i === Math.floor(items.length/2) && <div className={"absolute h-px w-full bg-slate-500 " +
                (items.length === 2 ? "-top-1.5" : "top-1/2")}/>}
            </div>
            <div className="relative flex flex-col justify-center gap-4">
              <Arrow label={item.via} centered={!item.reply}/>
              {item.reply && <Arrow label={item.reply} reverse/>}
            </div>
            <Box item={item} tone="green"/>
          </div>)}
        </div>
      </div>
      {!outside && note && <div className="mt-2 text-center leading-5 text-emerald-800">{note}</div>}
    </div>
    {outside && <div className="relative pt-12">
      <div aria-hidden="true" className="absolute left-[calc(16%+7px)] top-[23px] h-px bg-slate-500" style={{ right: outside.length === 2 ? "24%" : "50%" }}/>
      <div className="absolute inset-x-[21%] top-0 flex h-12 items-center justify-center overflow-auto">
        <span className="my-auto rounded-md bg-slate-100 px-2 py-0.5 text-center text-[11px] leading-4 text-slate-700">{bridge}</span>
      </div>
      <div className="flex gap-[4%]">
        {outside.map((item,i) => <div key={i} className="relative flex min-w-0 flex-1 flex-col">
          <div aria-hidden="true" className="absolute -top-[25px] left-1/2 h-6 w-px bg-slate-500">
            <span className="absolute -bottom-px -left-[3px] size-[7px] rotate-45 border-b border-r border-slate-500"/>
          </div>
          <Box item={item} tone="purple"/>
        </div>)}
      </div>
    </div>}
    {outside && note && <div className="mt-2 text-center leading-5 text-emerald-800">{note}</div>}
  </div>;
}
