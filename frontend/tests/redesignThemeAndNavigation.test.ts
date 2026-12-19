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
const PUBLIC_ASSETS_DIR = path.resolve(TEST_DIR, "../public/assets");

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

const { NavbarView } = await import("../src/components/layout/Navbar.tsx");
const { Footer } = await import("../src/components/layout/Footer.tsx");
const { HomePage } = await import("../src/pages/HomePage.tsx");
const { HOTEL_BRAND_ASSETS, HOTEL_GALLERY_ITEMS, getBranchMedia, getCategoryRoomMedia } =
  await import("../src/utils/hotelMedia.ts");

test("Four-gradient luxury hospitality palette tokens exist cleanly", () => {
  const varsCss = fs.readFileSync(path.join(SRC_ROOT, "styles/variables.css"), "utf8").toLowerCase();
  for (const expectedHex of ["#080f2e", "#14245a", "#6848c7", "#a993ff", "#d9bd8a", "#f2eaf2"]) {
    assert.ok(varsCss.includes(expectedHex), `Expected refined luxury palette token ${expectedHex} in variables.css`);
  }
  for (const removedHex of ["#561c24", "#6d2932", "#4f46e5", "#0033ff"]) {
    assert.ok(!varsCss.includes(removedHex), `Old palette token ${removedHex} must not remain in variables.css`);
  }
  assert.match(varsCss, /--gradient-1:/i);
  assert.match(varsCss, /--gradient-4:/i);
  assert.match(varsCss, /cormorant garamond/i);
});

test("Downloaded Hotel H Grand images exist in public/assets and map accurately", () => {
  assert.ok(fs.existsSync(path.join(PUBLIC_ASSETS_DIR, "hotelhgrand-logo.jpg")));
  assert.ok(fs.existsSync(path.join(PUBLIC_ASSETS_DIR, "hero-hotelhgrand.webp")));
  assert.equal(HOTEL_GALLERY_ITEMS.length, 11);

  for (const item of HOTEL_GALLERY_ITEMS) {
    const filename = path.basename(item.src);
    assert.ok(
      fs.existsSync(path.join(PUBLIC_ASSETS_DIR, filename)),
      `Missing local asset file: ${filename}`
    );
  }

  assert.equal(getBranchMedia({ name: "Hastinapuram", code: "HGR-HYD-01" }).isAuthenticPropertyPhoto, true);
  assert.equal(getBranchMedia({ name: "Panjagutta", code: "HGR-HYD-02" }).isAuthenticPropertyPhoto, true);
  assert.equal(getBranchMedia({ name: "Hayathnagar", code: "HGR-HYD-03" }).isAuthenticPropertyPhoto, true);
  assert.equal(getBranchMedia({ name: "LB Nagar", code: "HGR-HYD-04" }).isAuthenticPropertyPhoto, false);

  assert.match(getCategoryRoomMedia(true, { name: "Panjagutta", code: "HGR-HYD-02" }).src, /ac-room-panjagutta/);
  assert.match(getCategoryRoomMedia(false, { name: "Hayathnagar", code: "HGR-HYD-03" }).src, /non-ac-room-hayathnagar/);
});

test("Public Header and Footer expose clean Fit Song–inspired navigation without staff leakage", () => {
  const navHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ["/"] },
      React.createElement(NavbarView, {
        theme: "dark",
        user: null,
        isStaff: false,
        mobileOpen: true,
        onToggleTheme: () => undefined,
        onToggleMobile: () => undefined,
        onCloseMobile: () => undefined,
        onLogout: () => undefined,
      })
    )
  );

  for (const label of ["Home", "About", "Rooms", "Facilities", "Gallery", "Contact", "Book Now"]) {
    assert.ok(navHtml.includes(label), `Navbar missing public nav item: ${label}`);
  }
  assert.doesNotMatch(navHtml, /Our Branches/);
  assert.match(navHtml, /src="\/assets\/hotelhgrand-logo\.jpg"/);

  const footerHtml = renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(Footer))
  );
  assert.match(footerHtml, /src="\/assets\/hotelhgrand-logo\.jpg"/);
  assert.match(footerHtml, /Hastinapuram/);
  assert.match(footerHtml, /LB Nagar/);
  assert.doesNotMatch(footerHtml, /login|register|owner|manager/i);
});

test("HomePage removes Live Category Options by Branch & Our Branches sections cleanly", () => {
  const homeSource = fs.readFileSync(path.join(SRC_ROOT, "pages/HomePage.tsx"), "utf8");
  assert.doesNotMatch(homeSource, /Live Category Options by Branch/);
  assert.doesNotMatch(homeSource, /Our Branches/);
  assert.doesNotMatch(homeSource, /id="branches"/);

  const html = renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(HomePage))
  );

  assert.match(html, /Experience Comfort\. Discover Luxury\./);
  assert.match(html, /Book Now/);
  assert.match(html, /Explore Rooms/);
  assert.match(html, /id="about"/);
  assert.match(html, /id="rooms"/);
  assert.match(html, /id="facilities"/);
  assert.match(html, /id="gallery"/);
  assert.match(html, /id="contact"/);
  assert.doesNotMatch(html, /id="branches"/);
  assert.doesNotMatch(html, /Our Branches/);
  assert.doesNotMatch(html, /Live Category Options by Branch/);
  assert.match(html, /Non-AC Rooms Only/);
  assert.doesNotMatch(html, /Room 10\d/);
  assert.ok(HOTEL_BRAND_ASSETS.heroBackdrop.startsWith("/assets/"));
});
