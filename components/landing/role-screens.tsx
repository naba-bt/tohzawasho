"use client";

import * as Tabs from "@radix-ui/react-tabs";

import { cn } from "@/lib/utils";
import { DevicePicture, PagePicture } from "./device-frames";
import { SCREENS } from "./screens";

const ROLES = [
  {
    id: "waiter",
    name: "Waiter",
    title: "Sees every table and what is ready to carry",
    facts: ["Accepts a table's first order", "Hears a bell when a guest calls", "Takes the payment at the table"],
  },
  {
    id: "kitchen",
    name: "Kitchen",
    title: "Cooks from one list, oldest dish first",
    facts: ["Taps Start, then Ready", "Sees how long each dish has waited", "Reads the guest's note on the dish"],
  },
  {
    id: "bar",
    name: "Bar",
    title: "Gets the drinks and nothing else",
    facts: ["Works like the kitchen screen", "Hears its own bell for new drinks", "Leaves the food to the kitchen"],
  },
  {
    id: "owner",
    name: "Owner",
    title: "Sees the money and changes the menu",
    facts: ["Checks the day's sales and best sellers", "Marks a dish sold out in one tap", "Adds and removes staff accounts"],
  },
] as const;

/** Four jobs, four screens: choose a job and its real screen comes forward. */
export function RoleScreens() {
  return (
    <Tabs.Root defaultValue="waiter" className="mt-10 lg:mt-14">
      <Tabs.List
        aria-label="Choose a job"
        className="grid grid-cols-4 gap-1.5 sm:flex sm:gap-2"
      >
        {ROLES.map((r) => (
          <Tabs.Trigger
            key={r.id}
            value={r.id}
            className="h-12 rounded-full border border-copper-200/40 text-[0.9375rem] font-semibold text-copper-100 transition-colors duration-200 hover:border-copper-200 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:px-6 sm:text-base data-[state=active]:border-white data-[state=active]:bg-white data-[state=active]:text-copper-950"
          >
            {r.name}
          </Tabs.Trigger>
        ))}
      </Tabs.List>

      {/* All four lie on top of each other, so the section keeps its height and the pictures can fade into one another. */}
      <div className="mt-8 grid lg:mt-10">
        {ROLES.map((r) => (
          <Tabs.Content
            key={r.id}
            value={r.id}
            forceMount
            className={cn(
              "col-start-1 row-start-1 grid gap-8 rounded-2xl transition-[opacity,transform,visibility] duration-300 [transition-timing-function:cubic-bezier(0.23,1,0.32,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-8 focus-visible:ring-offset-[#5a3517] lg:grid-cols-12 lg:items-center lg:gap-12",
              "data-[state=inactive]:invisible data-[state=inactive]:translate-y-3 data-[state=inactive]:opacity-0 motion-reduce:transition-none motion-reduce:data-[state=inactive]:translate-y-0"
            )}
          >
            <div className="lg:col-span-4">
              <h3 className="text-balance text-[clamp(1.75rem,1.4rem+1.4vw,2.5rem)] font-medium leading-[1.12] tracking-[-0.025em]">
                {r.title}
              </h3>
              <ul className="mt-6 divide-y divide-copper-200/25 border-y border-copper-200/25">
                {r.facts.map((f) => (
                  <li key={f} className="py-3.5 text-base text-copper-100 lg:text-lg">
                    {f}
                  </li>
                ))}
              </ul>
            </div>
            <div className="lg:col-span-8">
              {r.id === "waiter" && (
                <div className="relative pb-[7%] pr-[9%]">
                  <DevicePicture kind="tablet" screen={SCREENS.ordersRequest} />
                  <DevicePicture kind="phone" screen={SCREENS.payment} className="absolute bottom-0 right-0 w-[25%]" />
                </div>
              )}
              {r.id === "kitchen" && <DevicePicture kind="tablet" screen={SCREENS.kitchenReady} />}
              {r.id === "bar" && <DevicePicture kind="tablet" screen={SCREENS.bar} />}
              {r.id === "owner" && <PagePicture screen={SCREENS.dashboard} sizes="(min-width: 1320px) 830px, 92vw" />}
            </div>
          </Tabs.Content>
        ))}
      </div>
    </Tabs.Root>
  );
}
