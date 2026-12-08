/**
 * Seed script: Front Office app (patient registration and past medical records) + menu, resource, actions,
 * and the permissions of the "front-office" organization role.
 *
 * Single command:
 *   pnpm seed:front-office-menu        (uses DATABASE_URL from process env)
 *   pnpm seed:front-office-menu:dev    (loads .env first)
 *
 * Idempotent — safe to re-run. Role permissions are MERGED into the existing ones, never replaced.
 * The organization must already exist. The FHIR resources (patient, document_reference, ...) and their
 * create/read/update/delete actions must exist too (seed:app-admin-fhir creates them); the script
 * warns for any that are missing.
 *
 * The app slug "front-office" is also the first URL segment in hms-console (/front-office/...), and the
 * menu hrefs below are app paths there. Keep all three in step. hms-console must also list "/front-office"
 * in LANDING_PREFIXES (shared/entities/auth/post-login.ts) once its pages exist; until then it ignores
 * this app's menu links.
 *
 * Two kinds of permission are involved, as in the administration seed:
 *   - menu key   <item-slug>:read    may OPEN the page (created here, one per menu item)
 *   - FHIR key   patient:create ...  may change data (already exist, see seed:app-admin-fhir)
 * Hiding a menu entry is not security: every page also checks its menu key on the server, and the FHIR
 * gateway checks the FHIR key from the token.
 *
 * What the front office does:
 *   - registers patients (create and edit; no delete, which stays with administrators)
 *   - uploads a patient's past medical records, stored as FHIR DocumentReference records
 *
 * Menu structure:
 *   FRONT DESK (group)
 *     ├─ Patients
 *     └─ Medical records
 */

import { PrismaClient } from "../prisma/generated/prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { randomUUID } from "crypto";

// ------------------------------------------------------------------ //
// Database
// ------------------------------------------------------------------ //

const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? "" });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

// ------------------------------------------------------------------ //
// Constants
// ------------------------------------------------------------------ //

const APP_SLUG = "front-office";
const APP_NAME = "Front Office";
const APP_DESCRIPTION = "Patient registration and past medical records";

/** App-level resource that owns the menu permission keys. */
const MENU_RESOURCE = "front-office";

const ORG_SLUG = "kumaran-gastro-and-liver-care-center";
/** The org role the front-desk staff sign in with (members carry it in member.role). */
const FRONT_OFFICE_ROLE = "front-office";

/**
 * FHIR permissions the role needs, as { resource: actions }. They must exist already (seed:app-admin-fhir).
 *   patient, document_reference   register patients and keep their records (no delete)
 *   organization, practitioner    read only: the pickers on the patient form (managing organization,
 *                                 general practitioner)
 */
const FHIR_GRANTS: Record<string, string[]> = {
  patient: ["create", "read", "update"],
  document_reference: ["create", "read", "update"],
  organization: ["read"],
  practitioner: ["read"],
};

// ------------------------------------------------------------------ //
// Menu definition
// ------------------------------------------------------------------ //

interface MenuItem {
  label: string;
  /** Unique per app AND used as the permission key prefix (<slug>:read), which is unique globally. */
  slug: string;
  href: string;
  /** lucide icon name; must exist in hms-console's client/shell/nav-icon.tsx to be drawn. */
  icon: string;
}

interface MenuGroup {
  label: string;
  slug: string;
  items: MenuItem[];
}

const MENU_GROUPS: MenuGroup[] = [
  {
    label: "Front desk",
    slug: "front-office-front-desk",
    items: [
      {
        label: "Patients",
        slug: "front-office-patients",
        href: "/front-office/patients",
        icon: "users",
      },
      {
        label: "Medical records",
        slug: "front-office-medical-records",
        href: "/front-office/medical-records",
        icon: "file-text",
      },
    ],
  },
];

const ALL_ITEMS = MENU_GROUPS.flatMap((group) => group.items);

// ------------------------------------------------------------------ //
// Helpers
// ------------------------------------------------------------------ //

function permKey(itemSlug: string): string {
  return `${itemSlug}:read`;
}

// ------------------------------------------------------------------ //
// Main
// ------------------------------------------------------------------ //

async function main() {
  // ── Phase 1: Check the organization first (before writing anything) ─
  console.log("\n━━━ Phase 1: Organization ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");

  const org = await prisma.organization.findUnique({
    where: { slug: ORG_SLUG },
  });
  if (!org) {
    throw new Error(
      `Organization "${ORG_SLUG}" not found. Check ORG_SLUG at the top of this script.`,
    );
  }
  console.log(`\n  Found org: "${org.name}" (${org.id})`);

  // ── Phase 2: App ──────────────────────────────────────────────────
  console.log("\n━━━ Phase 2: Front Office App ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");

  const app = await prisma.app.upsert({
    where: { slug: APP_SLUG },
    create: {
      name: APP_NAME,
      slug: APP_SLUG,
      description: APP_DESCRIPTION,
      isActive: true,
    },
    update: { name: APP_NAME, description: APP_DESCRIPTION, isActive: true },
  });
  console.log(`\n  App: "${app.name}" (${app.id})`);

  // ── Phase 3: Menu nodes ───────────────────────────────────────────
  console.log("\n━━━ Phase 3: Menu Nodes ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");

  for (let gi = 0; gi < MENU_GROUPS.length; gi++) {
    const group = MENU_GROUPS[gi]!;

    const groupNode = await prisma.appMenuNode.upsert({
      where: { appId_slug: { appId: app.id, slug: group.slug } },
      create: {
        appId: app.id,
        label: group.label,
        slug: group.slug,
        type: "GROUP",
        order: gi,
        isVisible: true,
        permissionKeys: [],
      },
      update: { parentId: null, label: group.label, order: gi, isVisible: true },
    });
    console.log(`\n  GROUP: "${group.label}" (${groupNode.id})`);

    for (let ii = 0; ii < group.items.length; ii++) {
      const item = group.items[ii]!;
      await prisma.appMenuNode.upsert({
        where: { appId_slug: { appId: app.id, slug: item.slug } },
        create: {
          appId: app.id,
          parentId: groupNode.id,
          label: item.label,
          slug: item.slug,
          href: item.href,
          icon: item.icon,
          type: "ITEM",
          order: ii,
          isVisible: true,
          permissionKeys: [],
        },
        update: {
          parentId: groupNode.id,
          label: item.label,
          href: item.href,
          icon: item.icon,
          order: ii,
          isVisible: true,
        },
      });
      console.log(`    ITEM: "${item.label}" → ${item.href}`);
    }
  }

  // ── Phase 4: Menu resource + one read action per item ─────────────
  console.log("\n━━━ Phase 4: Resource & Actions ━━━━━━━━━━━━━━━━━━━━━━━━━━━━");

  const resource = await prisma.resource.upsert({
    where: { name: MENU_RESOURCE },
    create: {
      name: MENU_RESOURCE,
      description: "Front office pages (patient registration and medical records)",
    },
    update: { description: "Front office pages (patient registration and medical records)" },
  });
  console.log(`\n  Resource: "${resource.name}" (${resource.id})`);

  for (const item of ALL_ITEMS) {
    const key = permKey(item.slug);
    const description = `Open the ${item.label} page`;
    const action = await prisma.resourceAction.upsert({
      where: { key },
      create: { resourceId: resource.id, name: item.label, key, description },
      update: { name: item.label, description },
    });
    console.log(`  Action: ${action.key}`);
  }

  // ── Phase 5: AppResource links ────────────────────────────────────
  console.log("\n━━━ Phase 5: AppResource Links ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");

  await prisma.appResource.upsert({
    where: { appId_resourceId: { appId: app.id, resourceId: resource.id } },
    create: { appId: app.id, resourceId: resource.id },
    update: {},
  });
  console.log(`\n  "${resource.name}" linked to app "${app.name}"`);

  // FHIR resources the front office works with. A missing one is not granted below either.
  const missingFhir = new Set<string>();
  for (const name of Object.keys(FHIR_GRANTS)) {
    const fhir = await prisma.resource.findUnique({ where: { name } });
    if (!fhir) {
      missingFhir.add(name);
      console.warn(
        `  WARN: FHIR resource "${name}" not found. Run seed:app-admin-fhir, then re-run this script.`,
      );
      continue;
    }
    await prisma.appResource.upsert({
      where: { appId_resourceId: { appId: app.id, resourceId: fhir.id } },
      create: { appId: app.id, resourceId: fhir.id },
      update: {},
    });
    console.log(`  "${name}" linked to app "${app.name}"`);
  }

  // ── Phase 6: permissionKeys on each ITEM menu node ────────────────
  console.log("\n━━━ Phase 6: Menu Node permissionKeys ━━━━━━━━━━━━━━━━━━━━━━");

  for (const item of ALL_ITEMS) {
    const key = permKey(item.slug);
    const { count } = await prisma.appMenuNode.updateMany({
      where: { appId: app.id, slug: item.slug },
      data: { permissionKeys: [key] },
    });
    if (count > 0) {
      console.log(`\n  "${item.slug}" → [${key}]`);
    } else {
      console.warn(`\n  WARN: No node for slug "${item.slug}"`);
    }
  }

  // ── Phase 7: Grant to the org's front-office role (merge) ─────────
  //
  // getUserPermissions() reads the role's JSON { [resource]: [actions] } as "resource:action" keys,
  // so a menu key "front-office-patients:read" is stored as { "front-office-patients": ["read"] }
  // and a FHIR key "patient:create" as { "patient": ["create"] }.
  //
  console.log("\n━━━ Phase 7: Org Role Permissions ━━━━━━━━━━━━━━━━━━━━━━━━━━━");

  const existingOrgRole = await prisma.organizationRole.findFirst({
    where: { organizationId: org.id, role: FRONT_OFFICE_ROLE },
  });

  // Parse up front so malformed JSON aborts instead of being overwritten.
  const permissionMap: Record<string, string[]> = existingOrgRole
    ? (JSON.parse(existingOrgRole.permission) as Record<string, string[]>)
    : {};

  const grant = (name: string, actions: string[]) => {
    permissionMap[name] = [...new Set([...(permissionMap[name] ?? []), ...actions])];
  };

  for (const item of ALL_ITEMS) grant(item.slug, ["read"]);

  const grantedFhir: string[] = [];
  for (const [name, actions] of Object.entries(FHIR_GRANTS)) {
    if (missingFhir.has(name)) continue;
    grant(name, actions);
    grantedFhir.push(...actions.map((action) => `${name}:${action}`));
  }
  const permissionJson = JSON.stringify(permissionMap);

  if (existingOrgRole) {
    await prisma.organizationRole.update({
      where: { id: existingOrgRole.id },
      data: { permission: permissionJson },
    });
    console.log(`\n  Role "${FRONT_OFFICE_ROLE}" updated (permissions merged).`);
  } else {
    await prisma.organizationRole.create({
      data: {
        id: randomUUID(),
        organizationId: org.id,
        role: FRONT_OFFICE_ROLE,
        permission: permissionJson,
      },
    });
    console.log(`\n  Role "${FRONT_OFFICE_ROLE}" created.`);
  }

  const menuKeys = ALL_ITEMS.map((item) => permKey(item.slug));

  // ── Summary ───────────────────────────────────────────────────────
  console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("✓ Seed complete.\n");
  console.log("  App:        ", APP_NAME, `(slug: ${APP_SLUG})`);
  console.log("  Org:        ", org.name, `(slug: ${ORG_SLUG})`);
  console.log("  Role:       ", FRONT_OFFICE_ROLE);
  console.log("  Menu keys:  ", menuKeys.join(", "));
  console.log("  FHIR keys:  ", grantedFhir.join(", ") || "(none)");
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
