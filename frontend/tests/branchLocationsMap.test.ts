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
import type { PublicBranch } from "../src/types/api";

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

const { BranchLocationsMap } = await import("../src/components/branches/BranchLocationsMap.tsx");
const { BranchCard } = await import("../src/components/common/BranchCard.tsx");
const {
  extractGoogleMapsCid,
  formatBranchFullAddress,
  getAuthoritativeMapsUrl,
  getBranchCoordinates,
  getGoogleMapsEmbedUrl,
} = await import("../src/utils/branchLocation.ts");

const HASTINAPURAM: PublicBranch = {
  id: 1,
  name: "Hastinapuram",
  code: "HGR-HYD-01",
  address: "209, Road No. 2, Phase 4, Balaji Colony Phase 1, Hastinapuram",
  city: "Hyderabad",
  state: "Telangana",
  country: "India",
  postal_code: "500070",
  phone: "8328441629",
  whatsapp: "8328441629",
  email: null,
  google_maps_url: "https://www.google.com/maps?cid=13199079978181570136",
  latitude: 17.3257908,
  longitude: 78.5574845,
};

const PANJAGUTTA: PublicBranch = {
  id: 2,
  name: "Panjagutta",
  code: "HGR-HYD-02",
  address: "CFF3+JMH, Punjagutta Rd, Matha Nagar, Somajiguda",
  city: "Hyderabad",
  state: "Telangana",
  country: "India",
  postal_code: "500082",
  phone: "8712831554",
  whatsapp: "8712831554",
  email: null,
  google_maps_url: "https://www.google.com/maps?cid=1270469797157603906",
  latitude: 17.4240638,
  longitude: 78.4542476,
};

test("Authoritative Hastinapuram and Panjagutta CID & coordinates resolve cleanly", () => {
  assert.equal(
    getAuthoritativeMapsUrl(HASTINAPURAM),
    "https://www.google.com/maps?cid=13199079978181570136"
  );
  assert.equal(extractGoogleMapsCid(HASTINAPURAM.google_maps_url), "13199079978181570136");
  assert.deepEqual(getBranchCoordinates(HASTINAPURAM), {
    latitude: 17.3257908,
    longitude: 78.5574845,
  });
  assert.equal(
    getGoogleMapsEmbedUrl(HASTINAPURAM),
    "https://maps.google.com/maps?cid=13199079978181570136&output=embed"
  );
  assert.match(formatBranchFullAddress(HASTINAPURAM), /500070/);

  assert.equal(
    getAuthoritativeMapsUrl(PANJAGUTTA),
    "https://www.google.com/maps?cid=1270469797157603906"
  );
  assert.equal(extractGoogleMapsCid(PANJAGUTTA.google_maps_url), "1270469797157603906");
  assert.deepEqual(getBranchCoordinates(PANJAGUTTA), {
    latitude: 17.4240638,
    longitude: 78.4542476,
  });
  assert.equal(
    getGoogleMapsEmbedUrl(PANJAGUTTA),
    "https://maps.google.com/maps?cid=1270469797157603906&output=embed"
  );
  assert.match(formatBranchFullAddress(PANJAGUTTA), /CFF3\+JMH.*500082/);
});

test("BranchLocationsMap and BranchCard render exact CID links and verified markers", () => {
  const branches = [HASTINAPURAM, PANJAGUTTA];

  const hastiMapHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(BranchLocationsMap, { branches, initialBranchId: 1 })
    )
  );
  assert.match(hastiMapHtml, /cid=13199079978181570136/);
  assert.match(hastiMapHtml, /17\.3257908, 78\.5574845/);
  assert.match(hastiMapHtml, /209, Road No\. 2, Phase 4, Balaji Colony Phase 1/);
  assert.match(hastiMapHtml, /Book Hastinapuram Rooms/);
  assert.doesNotMatch(hastiMapHtml, /Verified Map Pins/i);
  assert.doesNotMatch(hastiMapHtml, /branch-pin-bar/);
  assert.doesNotMatch(hastiMapHtml, /branch-marker-chip/);
  assert.match(hastiMapHtml, /role="tab"/);

  const panjaMapHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(BranchLocationsMap, { branches, initialBranchId: 2 })
    )
  );
  assert.match(panjaMapHtml, /cid=1270469797157603906/);
  assert.match(panjaMapHtml, /17\.4240638, 78\.4542476/);
  assert.match(panjaMapHtml, /CFF3\+JMH, Punjagutta Rd, Matha Nagar, Somajiguda/);
  assert.match(panjaMapHtml, /Book Panjagutta Rooms/);
  assert.doesNotMatch(panjaMapHtml, /Verified Map Pins/i);
  assert.doesNotMatch(panjaMapHtml, /branch-pin-bar/);
  assert.doesNotMatch(panjaMapHtml, /branch-marker-chip/);

  const panjaCardHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(BranchCard, { branch: PANJAGUTTA })
    )
  );
  assert.match(panjaCardHtml, /https:\/\/www\.google\.com\/maps\?cid=1270469797157603906/);
  assert.match(panjaCardHtml, /GPS: 17\.4240638, 78\.4542476/);
});
