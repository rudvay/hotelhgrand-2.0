import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import ts from "typescript";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(TEST_DIR, "../src");

function resolveTsFilePath(baseFilePath: string): string | null {
  const candidates = [
    baseFilePath,
    `${baseFilePath}.tsx`,
    `${baseFilePath}.ts`,
    path.join(baseFilePath, "index.tsx"),
    path.join(baseFilePath, "index.ts"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentPath = fileURLToPath(context.parentURL);
      if (parentPath.startsWith(SRC_ROOT) || parentPath.startsWith(TEST_DIR)) {
        const targetBase = path.resolve(path.dirname(parentPath), specifier);
        const resolvedFile = resolveTsFilePath(targetBase);
        if (resolvedFile && (resolvedFile.endsWith(".ts") || resolvedFile.endsWith(".tsx"))) {
          return {
            url: pathToFileURL(resolvedFile).href,
            shortCircuit: true,
          };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && (url.endsWith(".tsx") || url.endsWith(".ts"))) {
      const filePath = fileURLToPath(url);
      if (filePath.startsWith(SRC_ROOT)) {
        const source = fs.readFileSync(filePath, "utf8");
        const transpiled = ts.transpileModule(source, {
          fileName: filePath,
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            esModuleInterop: true,
          },
        });
        return {
          format: "module",
          shortCircuit: true,
          source: transpiled.outputText,
        };
      }
    }
    return nextLoad(url, context);
  },
});

const {
  FloatingWhatsAppButton,
  WHATSAPP_BUSINESS_NUMBER_E164,
  buildWhatsAppContactUrl,
} = await import("../src/components/common/FloatingWhatsAppButton.tsx");

const {
  BookingCalendarPanel,
  BookingCalendarPicker,
  buildMonthCalendarGrid,
  combinePropertyDateAndTime,
  formatCalendarDisplayDate,
  formatMonthYearLabel,
  getCalendarDayStatus,
  stepYearMonth,
} = await import("../src/components/common/BookingCalendarPicker.tsx");

const { CategoryCard } = await import("../src/components/common/CategoryCard.tsx");
const { RoomCard } = await import("../src/components/common/RoomCard.tsx");
const { Layout } = await import("../src/components/layout/Layout.tsx");
const { AuthContext } = await import("../src/context/AuthContext.tsx");
const { ThemeProvider } = await import("../src/context/ThemeContext.tsx");

test("FloatingWhatsAppButton uses exact E.164 WhatsApp URL, accessible attributes, and public-only Layout mounting", () => {
  assert.equal(WHATSAPP_BUSINESS_NUMBER_E164, "919966111069");
  assert.equal(buildWhatsAppContactUrl(), "https://wa.me/919966111069");

  const btnHtml = renderToStaticMarkup(React.createElement(FloatingWhatsAppButton));
  assert.match(btnHtml, /href="https:\/\/wa\.me\/919966111069"/);
  assert.match(btnHtml, /aria-label="Chat with Hotel H Grand on WhatsApp"/);
  assert.match(btnHtml, /title="Chat on WhatsApp"/);
  assert.match(btnHtml, /target="_blank"/);
  assert.match(btnHtml, /rel="noopener noreferrer"/);

  // Public pages (homepage, rooms, branches) include FloatingWhatsAppButton
  for (const pubPath of ["/", "/rooms", "/branches"]) {
    const publicHtml = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              user: null,
              loading: false,
              isStaff: false,
              login: async () => {
                throw new Error("unused");
              },
              logout: async () => undefined,
              refreshProfile: async () => undefined,
            },
          },
          React.createElement(
            MemoryRouter,
            { initialEntries: [pubPath] },
            React.createElement(Layout, null, React.createElement("div", null, "Public Content"))
          )
        )
      )
    );
    assert.match(publicHtml, /floating-whatsapp-btn/, `Expected on ${pubPath}`);
    assert.match(publicHtml, /https:\/\/wa\.me\/919966111069/);
  }

  // Staff login pages completely hide FloatingWhatsAppButton
  for (const loginPath of ["/owner/login", "/manager/login"]) {
    const loginHtml = renderToStaticMarkup(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              user: null,
              loading: false,
              isStaff: false,
              login: async () => {
                throw new Error("unused");
              },
              logout: async () => undefined,
              refreshProfile: async () => undefined,
            },
          },
          React.createElement(
            MemoryRouter,
            { initialEntries: [loginPath] },
            React.createElement(Layout, null, React.createElement("div", null, "Login Page"))
          )
        )
      )
    );
    assert.doesNotMatch(loginHtml, /floating-whatsapp-btn/, `Must hide on ${loginPath}`);
    assert.doesNotMatch(loginHtml, /919966111069/);
  }

  // Owner & Manager dashboard pages completely hide FloatingWhatsAppButton
  const staffRoutes = [
    "/manage/operations",
    "/manage/rooms",
    "/manage/finance",
    "/manage/team",
    "/manage/media",
    "/manage/branches",
    "/manage/staff",
    "/manage/expenses",
    "/manage/settings",
  ];
  for (const role of ["owner", "branch_manager"] as const) {
    for (const dashPath of staffRoutes) {
      const staffHtml = renderToStaticMarkup(
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(
            AuthContext.Provider,
            {
              value: {
                user: {
                  id: role === "owner" ? 1 : 2,
                  full_name: role === "owner" ? "Owner" : "Manager",
                  email: `${role}@hotelhgrand.in`,
                  phone: null,
                  role,
                  branch_id: role === "owner" ? null : 1,
                  is_active: true,
                  created_at: null,
                  branch:
                    role === "owner"
                      ? null
                      : { id: 1, name: "Hastinapuram", code: "HGR-HYD-01", city: "Hyderabad" },
                },
                loading: false,
                isStaff: true,
                login: async () => {
                  throw new Error("unused");
                },
                logout: async () => undefined,
                refreshProfile: async () => undefined,
              },
            },
            React.createElement(
              MemoryRouter,
              { initialEntries: [dashPath] },
              React.createElement(Layout, null, React.createElement("div", null, "Staff Workspace"))
            )
          )
        )
      );
      assert.doesNotMatch(staffHtml, /floating-whatsapp-btn/, `Must hide for ${role} on ${dashPath}`);
      assert.doesNotMatch(staffHtml, /919966111069/);
    }
  }

  const css = fs.readFileSync(path.join(SRC_ROOT, "styles/global.css"), "utf8");
  assert.match(css, /\.floating-whatsapp-wrap\s*\{[\s\S]*env\(safe-area-inset-right\)/);
  assert.match(css, /\.floating-whatsapp-wrap\s*\{[\s\S]*env\(safe-area-inset-bottom\)/);
  assert.match(css, /@media \(max-width: 639px\)[\s\S]*\.floating-whatsapp-btn/);
});

test("Rooms/Category cards omit promotional description text while keeping images, badges, pricing, and Book Now", () => {
  const acCardHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryCard, {
        option: {
          option_key: "1:ac",
          category_id: 1,
          branch_id: 1,
          name: "Standard",
          description: "Private air-conditioned rooms with flexible hourly and 24-hour packages.",
          is_ac: true,
          ac_label: "AC",
          pricing_mode: "package",
          pricing_packages: [
            {
              id: 11,
              is_ac: true,
              duration_hours: 2,
              package_price: 699,
              included_occupancy: 2,
              max_occupancy: 4,
              extra_person_fee: 300,
              weekday: null,
              is_special: false,
              special_name: null,
              special_inclusions: null,
              valid_from: null,
              valid_until: null,
            },
          ],
          weekday_offers: [],
          hourly_rate: null,
          full_day_rate: null,
          min_booking_hours: 2,
          max_occupancy: 4,
          amenities: ["Wi-Fi"],
          is_price_configured: true,
          price_status: "configured",
          available_rooms_count: 10,
          bookable_rooms_count: 10,
          is_bookable: true,
          meets_occupancy: true,
          meets_min_duration: true,
          booking_type: null,
          duration_units: null,
          unit_rate: 699,
          estimated_total: null,
          branch: { id: 1, name: "Hastinapuram", code: "HGR-HST", city: "Hyderabad" },
        },
      })
    )
  );
  assert.doesNotMatch(acCardHtml, /Private air-conditioned rooms with flexible hourly/);
  assert.doesNotMatch(acCardHtml, /room-card-desc/);
  assert.match(acCardHtml, /Standard · AC/);
  assert.match(acCardHtml, /699/);
  assert.match(acCardHtml, /Book Now/);

  const nonAcCardHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryCard, {
        option: {
          option_key: "1:non_ac",
          category_id: 1,
          branch_id: 1,
          name: "Standard",
          description: null,
          is_ac: false,
          ac_label: "Non-AC",
          pricing_mode: "package",
          pricing_packages: [
            {
              id: 12,
              is_ac: false,
              duration_hours: 2,
              package_price: 599,
              included_occupancy: 2,
              max_occupancy: 4,
              extra_person_fee: 300,
              weekday: null,
              is_special: false,
              special_name: null,
              special_inclusions: null,
              valid_from: null,
              valid_until: null,
            },
          ],
          weekday_offers: [],
          hourly_rate: null,
          full_day_rate: null,
          min_booking_hours: 1,
          max_occupancy: 4,
          amenities: [],
          is_price_configured: true,
          price_status: "configured",
          available_rooms_count: 10,
          bookable_rooms_count: 10,
          is_bookable: true,
          meets_occupancy: true,
          meets_min_duration: true,
          booking_type: null,
          duration_units: null,
          unit_rate: 599,
          estimated_total: null,
          branch: { id: 2, name: "Panjagutta", code: "HGR-PJG", city: "Hyderabad" },
        },
      })
    )
  );
  assert.doesNotMatch(nonAcCardHtml, /Comfortable private Non-AC rooms/);
  assert.doesNotMatch(nonAcCardHtml, /room-card-desc/);
  assert.match(nonAcCardHtml, /Standard · Non-AC/);
  assert.match(nonAcCardHtml, /599/);
  assert.match(nonAcCardHtml, /Book Now/);

  const roomCardHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(RoomCard, {
        room: {
          id: 99,
          branch_id: 1,
          category_id: 1,
          room_number: "101",
          floor: 1,
          is_ac: true,
          status: "available",
          hourly_rate: 699,
          full_day_rate: 1599,
          effective_hourly_rate: 699,
          effective_full_day_rate: 1599,
          effective_max_occupancy: 4,
          effective_min_booking_hours: 2,
          amenities: ["Wi-Fi"],
          is_price_configured: true,
          price_status: "configured",
          branch: { id: 1, name: "Hastinapuram", code: "HGR-HST", city: "Hyderabad" },
          category: {
            id: 1,
            name: "Standard",
            description: "Should not render on card",
            max_occupancy: 4,
            min_booking_hours: 2,
            base_hourly_rate: 699,
            base_full_day_rate: 1599,
          },
        },
      })
    )
  );
  assert.doesNotMatch(roomCardHtml, /Should not render on card/);
  assert.doesNotMatch(roomCardHtml, /room-card-desc/);
});

test("BookingCalendarPicker builds accurate months, navigates cleanly, and disables past and unavailable dates", () => {
  assert.deepEqual(stepYearMonth(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(stepYearMonth(2027, 1, -1), { year: 2026, month: 12 });
  assert.equal(formatMonthYearLabel(2026, 12), "December 2026");
  assert.equal(formatCalendarDisplayDate("2026-12-21"), "Mon, 21 Dec 2026");

  // Selecting today clamps time if current selected clock time is earlier than minTime
  assert.equal(
    combinePropertyDateAndTime("2026-12-21", "09:00", "2026-12-21T12:35"),
    "2026-12-21T12:35"
  );
  assert.equal(
    combinePropertyDateAndTime("2026-12-22", "09:00", "2026-12-21T12:35"),
    "2026-12-22T09:00"
  );

  const decGrid = buildMonthCalendarGrid(2026, 12);
  assert.equal(decGrid.filter((c) => c.dayNumber !== null).length, 31);
  assert.equal(decGrid.length % 7, 0);

  const unavailable = new Set(["2026-12-25"]);
  assert.equal(
    getCalendarDayStatus({
      dateKey: "2026-12-20",
      selectedDateKey: "2026-12-22",
      minDateKey: "2026-12-21",
      unavailableSet: unavailable,
    }),
    "past"
  );
  assert.equal(
    getCalendarDayStatus({
      dateKey: "2026-12-25",
      selectedDateKey: "2026-12-22",
      minDateKey: "2026-12-21",
      unavailableSet: unavailable,
    }),
    "unavailable"
  );
  assert.equal(
    getCalendarDayStatus({
      dateKey: "2026-12-22",
      selectedDateKey: "2026-12-22",
      minDateKey: "2026-12-21",
      unavailableSet: unavailable,
    }),
    "selected"
  );
  assert.equal(
    getCalendarDayStatus({
      dateKey: "2026-12-23",
      selectedDateKey: "2026-12-22",
      minDateKey: "2026-12-21",
      unavailableSet: unavailable,
    }),
    "selectable"
  );

  const pickerHtml = renderToStaticMarkup(
    React.createElement(BookingCalendarPicker, {
      idPrefix: "cat-check-in",
      value: "2026-12-22T10:00",
      minDateTimeLocal: "2026-12-21T09:00",
      unavailableDates: ["2026-12-25"],
      defaultOpen: true,
      onChange: () => undefined,
    })
  );
  assert.match(pickerHtml, /December 2026/);
  assert.match(pickerHtml, /disabled=""[^>]*aria-label="Previous month"/);
  assert.match(pickerHtml, /aria-label="Next month"/);
  assert.match(pickerHtml, /disabled=""[^>]*aria-label="Sun, 20 Dec 2026 — Past date, unavailable"/);
  assert.match(pickerHtml, /disabled=""[^>]*aria-label="Fri, 25 Dec 2026 — Unavailable"/);
  assert.match(pickerHtml, /Tue, 22 Dec 2026 — Selected check-in date/);
  assert.match(pickerHtml, /booking-calendar-day-selected/);
  assert.match(pickerHtml, /booking-calendar-day-past/);
  assert.match(pickerHtml, /booking-calendar-day-unavailable/);
  assert.match(pickerHtml, /type="time"/);

  const janPanelHtml = renderToStaticMarkup(
    React.createElement(BookingCalendarPanel, {
      idPrefix: "browse-check-in",
      selectedDateKey: "2027-01-10",
      minDateKey: "2026-12-21",
      onSelectDateKey: () => undefined,
    })
  );
  assert.match(janPanelHtml, /January 2027/);
  assert.doesNotMatch(janPanelHtml, /disabled=""[^>]*aria-label="Previous month"/);
});
