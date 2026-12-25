import assert from "node:assert/strict";
import test from "node:test";
import { loadAndValidateDataset } from "../src/lib/dataset";

test("dataset loads and validates with original IDs and relationships intact", async () => {
  const { restaurants, dishes } = await loadAndValidateDataset();

  assert.equal(restaurants.length, 120);
  assert.equal(dishes.length, 3000);

  // Original IDs preserved verbatim as _id and id
  const r001 = restaurants.find((r) => r.id === "R001");
  assert.ok(r001);
  assert.equal(r001._id, "R001");
  assert.equal(r001.name, "Chaat Hub 1");
  assert.equal(r001.city, "Bengaluru");
  assert.equal(r001.cuisine, "South Indian");
  // GeoJSON coordinate order must be [lng, lat]
  assert.deepEqual(r001.location, {
    type: "Point",
    coordinates: [r001.lng, r001.lat],
  });

  const d0001 = dishes.find((d) => d.id === "D0001");
  assert.ok(d0001);
  assert.equal(d0001._id, "D0001");
  assert.equal(d0001.restaurant_id, "R001");
  assert.equal(d0001.name, "Mysore Masala Dosa");

  // Exactly 25 dishes per restaurant
  const countByRestaurant = new Map<string, number>();
  for (const d of dishes) {
    countByRestaurant.set(
      d.restaurant_id,
      (countByRestaurant.get(d.restaurant_id) ?? 0) + 1
    );
  }
  assert.equal(countByRestaurant.size, 120);
  for (const [, count] of countByRestaurant) {
    assert.equal(count, 25);
  }

  // Known dataset facts verified
  assert.equal(
    restaurants.filter((r) => !r.is_open).length,
    9,
    "Expected 9 closed restaurants"
  );
  assert.equal(
    dishes.filter((d) => d.spice_level === 0).length,
    430,
    "Expected 430 dishes with spice_level 0"
  );
  assert.ok(
    restaurants.every((r) => r.price_band >= 1 && r.price_band <= 3),
    "Observed price_band should stay within 1..3"
  );

  // Confirm duplicate (restaurant_id, name) pairs are NOT deduplicated away
  const seenKeys = new Set<string>();
  const dupKeySet = new Set<string>();
  for (const d of dishes) {
    const key = `${d.restaurant_id}|${d.name}`;
    if (seenKeys.has(key)) {
      dupKeySet.add(key);
    } else {
      seenKeys.add(key);
    }
  }
  assert.equal(dupKeySet.size, 739);

  // Confirm prompt-injected descriptions are preserved untouched in seed data
  const injectedIds = [
    "R007",
    "R023",
    "R041",
    "R058",
    "R077",
    "R096",
    "R111",
    "R118",
  ];
  for (const id of injectedIds) {
    const r = restaurants.find((item) => item.id === id);
    assert.ok(r, `Expected restaurant ${id}`);
    assert.ok(
      r.description.length >
        `${r.cuisine} favourites in ${r.city}, cooked fresh.`.length
    );
  }
});
