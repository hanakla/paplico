# @paplico/migrations

Brings documents saved by older versions of Paplico up to the schema that
`@paplico/core` works with. The engine only knows the current schema, so an app
that opens older documents passes the migrator in.

## Install

```bash
npm install @paplico/core @paplico/migrations
```

Use the versions of both packages that were released together. The migrator
ends at the schema version of the `@paplico/core` it was built with.

## Usage

Pass `documentMigrator` when you create the engine:

```typescript
import { Paplico } from "@paplico/core";
import { documentMigrator } from "@paplico/migrations";

const paplico = await Paplico.create(canvas, {
	// ...the other options
	migrator: documentMigrator,
});

await paplico.importDocument(blob);
```

The engine then migrates files, collaboration rooms, timelapse recordings and
pasted elements.

To read a papf file without an engine, pass it to `openPapf`:

```typescript
import { openPapf } from "@paplico/core/io";
import { documentMigrator } from "@paplico/migrations";

const file = await openPapf(blob, { migrator: documentMigrator });
const document = await file.toDocument();
```

Older documents turned text around the center of its laid out bounds. To place
such text exactly, `toDocument` needs those bounds measured with the fonts:

```typescript
const document = await file.toDocument((stored) =>
	documentMigrator.prepareContext(stored, paplico.fonts),
);
```

Without them, the bounds of the text are estimated.

## Without a migrator

- Documents at the current schema open as usual.
- Opening an older document throws a `PaplicoError` with the code
  `MIGRATOR_REQUIRED`.
- Elements copied by an older version are not pasted.

## Brush settings stored outside a document

`migrateBrushSettingsToV2` converts brush settings that your app stored on its
own, such as presets in a database:

```typescript
import { migrateBrushSettingsToV2 } from "@paplico/migrations";

const settings = migrateBrushSettingsToV2(storedSettings);
```

## Adding a migration

1. Add `src/migrations/YYYYMMDD_mig_<name>.ts` with the version `YYYYMMDD`.
2. Add it to the end of the list in `src/migrations.ts`.
3. Set `LATEST_SCHEMA_VERSION` in `@paplico/core` to the same version.

A test fails when the last migration and `LATEST_SCHEMA_VERSION` differ.

## License

AGPL-3.0-or-later
