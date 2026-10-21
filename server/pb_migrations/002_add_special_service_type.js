migrate((app) => {
  const sermons = app.findCollectionByNameOrId("sermons")
  const serviceType = sermons.fields.getByName("service_type")

  sermons.fields.add(new SelectField({
    id: serviceType.id,
    name: "service_type",
    required: true,
    maxSelect: 1,
    values: ["morning", "evening", "special"],
  }))

  app.save(sermons)
}, (app) => {
  // Down: remove the "special" value, but migrate existing rows first so no
  // sermon is left holding a value the field no longer allows.
  const sermons = app.findCollectionByNameOrId("sermons")
  const serviceType = sermons.fields.getByName("service_type")

  const special = app.findRecordsByFilter(
    "sermons",
    "service_type = 'special'",
    "",
    0,
    0
  )
  for (const record of special) {
    record.set("service_type", "morning")
    app.save(record)
  }

  sermons.fields.add(new SelectField({
    id: serviceType.id,
    name: "service_type",
    required: true,
    maxSelect: 1,
    values: ["morning", "evening"],
  }))

  app.save(sermons)
})
