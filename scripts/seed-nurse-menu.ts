/**
 * Seed script: Nurse app (outpatient vitals) + menu, resource, actions, and the permissions of the "nurse" organization
 * role.
 *
 *   pnpm seed:nurse-menu        (uses DATABASE_URL from process env)
 *   pnpm seed:nurse-menu:dev    (loads .env first)
 *
 * Idempotent. Role permissions are MERGED into the existing ones, never replaced. The organization must exist, and the
 * FHIR resources too (seed:app-admin-fhir); the script warns for any that are missing. It creates the role only: the
 * user is added and given the role in IAM by hand.
 *
 * The app slug "nurse" is the first URL segment in hms-console (/nurse/...).
 *
 * Menu structure:
 *   NURSING (group)
 *     └─ Outpatient   (today's appointments; the nurse records the vitals)
 *   INPATIENT CARE (group)
 *     └─ Inpatient    (patients in a bed; the nurse writes the TPR, bedside, notes, intake/output and shift charts)
 */

import { PrismaClient } from "../prisma/generated/prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { randomUUID } from "crypto";

const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? "" });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const APP = { slug: "nurse", name: "Nurse", description: "Outpatient vitals taken by nurses" };
const ORG_SLUG = "kumaran-gastro-and-liver-care-center";
const ROLE = "nurse";
/** Owns the menu permission keys. Not "practitioner": that is the FHIR resource. */
const MENU_RESOURCE = "nurse-app";

/**
 * FHIR permissions of a nurse, as { resource: actions }. The appointment list reads appointments, patients and the
 * doctor's name; saving the vitals starts the visit's Encounter and writes Observations (through the gateway, with
 * the nurse's own token). practitioner + practitioner_role: find the nurse's own profile and role, recorded as the
 * performer of the reading.
 */
const FHIR_GRANTS: Record<string, string[]> = {
  patient: ["read"],
  practitioner: ["read"],
  practitioner_role: ["read"],
  appointment: ["read"],
  encounter: ["create", "read"],
  observation: ["create", "read", "update"],
  // The inpatient list reads the stays (Encounters) and the ward or bed each is in.
  location: ["read"],
  // The medication chart: the doctor's stay medicines, and the doses the nurse records as given or not given.
  medication_request: ["read"],
  medication_administration: ["create", "read", "update"],
  // Whether the pharmacy has dispensed a medicine (its MedicationDispense), shown on the chart; the nurse never writes it.
  medication_dispense: ["read"],
};

/** Resources and actions created here if missing (the rest of what the nurse uses comes from the admin FHIR seed). */
const OWN_RESOURCES: Record<string, string[]> = {
  // The FHIR resource the medication chart writes. The admin FHIR seed also creates it, but that seed is tied to one database's
  // role id, so it may not have run (or may not run) on another one; creating it here (idempotent) makes this seed self-sufficient.
  medication_administration: ["create", "read", "update", "delete"],
};

/** HMS server permissions granted to the nurse role (none: the vitals use the FHIR permissions above). */
const HMS_GRANTS: Record<string, string[]> = {};

/** `slug` is unique per app and is the permission key prefix; `icon` must exist in hms-console's nav-icon.tsx. */
const MENU_GROUPS = [
  {
    label: "Nursing",
    slug: "nurse-nursing",
    items: [
      { label: "Outpatient", slug: "nurse-outpatient", href: "/nurse/outpatient", icon: "stethoscope" },
    ],
  },
  {
    label: "Inpatient care",
    slug: "nurse-inpatient-care",
    items: [{ label: "Inpatient", slug: "nurse-inpatient", href: "/nurse/inpatient", icon: "bed-double" }],
  },
];

const ALL_ITEMS = MENU_GROUPS.flatMap((group) => group.items);

async function main() {
  const org = await prisma.organization.findUnique({ where: { slug: ORG_SLUG } });
  if (!org) throw new Error(`Organization "${ORG_SLUG}" not found. Check ORG_SLUG at the top of this script.`);

  const app = await prisma.app.upsert({
    where: { slug: APP.slug },
    create: { ...APP, isActive: true },
    update: { name: APP.name, description: APP.description, isActive: true },
  });

  const resource = await prisma.resource.upsert({
    where: { name: MENU_RESOURCE },
    create: { name: MENU_RESOURCE, description: "Nurse pages" },
    update: { description: "Nurse pages" },
  });
  await prisma.appResource.upsert({
    where: { appId_resourceId: { appId: app.id, resourceId: resource.id } },
    create: { appId: app.id, resourceId: resource.id },
    update: {},
  });

  for (const [groupIndex, group] of MENU_GROUPS.entries()) {
    const groupNode = await prisma.appMenuNode.upsert({
      where: { appId_slug: { appId: app.id, slug: group.slug } },
      create: { appId: app.id, label: group.label, slug: group.slug, type: "GROUP", order: groupIndex, isVisible: true, permissionKeys: [] },
      update: { parentId: null, label: group.label, order: groupIndex, isVisible: true },
    });

    for (const [order, item] of group.items.entries()) {
      const key = `${item.slug}:read`;
      const node = { parentId: groupNode.id, label: item.label, href: item.href, icon: item.icon, order, isVisible: true, permissionKeys: [key] };
      await prisma.appMenuNode.upsert({
        where: { appId_slug: { appId: app.id, slug: item.slug } },
        create: { appId: app.id, slug: item.slug, type: "ITEM", ...node },
        update: node,
      });
      await prisma.resourceAction.upsert({
        where: { key },
        create: { resourceId: resource.id, name: item.label, key, description: `Open the ${item.label} page` },
        update: { name: item.label },
      });
      console.log(`  Menu: ${group.label} / ${item.label} → ${item.href} [${key}]`);
    }
  }

  for (const [name, actions] of Object.entries(OWN_RESOURCES)) {
    const own = await prisma.resource.upsert({
      where: { name },
      create: { name, description: `${name} API resource` },
      update: {},
    });
    for (const action of actions) {
      const key = `${name}:${action}`;
      await prisma.resourceAction.upsert({
        where: { key },
        create: { resourceId: own.id, name: `${name} ${action}`, key, description: `${action} on ${name}` },
        update: {},
      });
    }
    console.log(`  Resource: ${name} (${actions.join(", ")})`);
  }

  const existing = await prisma.organizationRole.findFirst({ where: { organizationId: org.id, role: ROLE } });
  // Parse up front so malformed JSON aborts instead of being overwritten.
  const permissionMap: Record<string, string[]> = existing ? (JSON.parse(existing.permission) as Record<string, string[]>) : {};
  const grant = (name: string, actions: string[]) => {
    permissionMap[name] = [...new Set([...(permissionMap[name] ?? []), ...actions])];
  };

  for (const item of ALL_ITEMS) grant(item.slug, ["read"]);
  for (const [name, actions] of Object.entries(FHIR_GRANTS)) {
    const fhir = await prisma.resource.findUnique({ where: { name } });
    if (!fhir) {
      console.warn(`  WARN: FHIR resource "${name}" not found, not granted. Run seed:app-admin-fhir, then re-run.`);
      continue;
    }
    await prisma.appResource.upsert({
      where: { appId_resourceId: { appId: app.id, resourceId: fhir.id } },
      create: { appId: app.id, resourceId: fhir.id },
      update: {},
    });
    grant(name, actions);
  }

  for (const [name, actions] of Object.entries(HMS_GRANTS)) {
    const own = await prisma.resource.findUnique({ where: { name } });
    if (!own) continue;
    await prisma.appResource.upsert({
      where: { appId_resourceId: { appId: app.id, resourceId: own.id } },
      create: { appId: app.id, resourceId: own.id },
      update: {},
    });
    grant(name, actions);
  }

  const permission = JSON.stringify(permissionMap);
  if (existing) await prisma.organizationRole.update({ where: { id: existing.id }, data: { permission } });
  else await prisma.organizationRole.create({ data: { id: randomUUID(), organizationId: org.id, role: ROLE, permission } });

  console.log(`\n✓ App "${APP.name}", role "${ROLE}" ${existing ? "updated" : "created"} in "${org.name}".`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
