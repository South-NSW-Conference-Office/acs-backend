// A stand-in for a mongoose model over an in-memory array, for route tests that
// must not touch a database.
//
// Filters run through sift, the query matcher mongoose itself depends on (pinned
// by mongoose, so it is always installed). A filter on a path the documents do
// not have therefore matches what MongoDB would match: `{ 'organizations.role':
// id }` finds nobody, and `{ teamId: { $exists: false } }` finds everybody.
//
// select(fields) keeps only the named fields (plus _id), dotted paths included,
// as mongoose does, so a test sees what a route sends. populate(path, select)
// swaps an id for the document it names when the test registered the target
// model under that path in `refs`, keeping only the selected fields the same
// way. It does not reproduce mongoose's refusal to populate a path the schema
// lacks; acs/mongoose-paths checks that.
const sift = require('sift').default;

const sameId = (a, b) => String(a?._id ?? a) === String(b?._id ?? b);

function fakeModel(initialDocs = [], refs = {}) {
  // `new Model(fields)` gives an unsaved document; save() stores it.
  let created = 0;
  const model = function FakeModel(fields) {
    created += 1;
    return asDocument({ _id: created.toString(16).padStart(24, 'f'), ...fields });
  };
  model.docs = [...initialDocs];
  model.refs = refs;

  // Each read hands out a copy, so a route that edits a document changes the
  // store only when it calls save().
  const asDocument = (stored) => {
    if (!stored) return null;
    const doc = { ...stored };
    Object.defineProperties(doc, {
      save: {
        value: async () => {
          const index = model.docs.findIndex((d) => sameId(d, doc));
          if (index === -1) model.docs.push({ ...doc });
          else model.docs[index] = { ...doc };
          return doc;
        },
      },
      populate: {
        value: async (arg, select) => {
          populateInto(model, doc, select ? { path: arg, select } : arg);
          return doc;
        },
      },
      toObject: { value: () => ({ ...doc }) },
      toJSON: { value: () => ({ ...doc }) },
    });
    return doc;
  };

  const query = (read) => {
    const populates = [];
    let pick = null;
    let selected;
    const chain = {
      populate: (arg, select) => {
        populates.push(select ? { path: arg, select } : arg);
        return chain;
      },
      select: (fields) => {
        selected = fields;
        return chain;
      },
      sort: () => chain,
      skip: () => chain,
      limit: () => chain,
      lean: () => chain,
      distinct: (field) => {
        pick = field;
        return chain;
      },
      then: (resolve, reject) => {
        try {
          const found = read();
          const docs = (Array.isArray(found) ? found : [found])
            .filter(Boolean)
            .map((d) => asDocument(selected === undefined ? d : pickFields(d, selected)));
          for (const doc of docs) {
            for (const arg of populates) populateInto(model, doc, arg);
          }
          if (pick) return resolve(docs.map((doc) => doc[pick]));
          return resolve(Array.isArray(found) ? docs : (docs[0] ?? null));
        } catch (error) {
          return reject ? reject(error) : Promise.reject(error);
        }
      },
    };
    return chain;
  };

  Object.assign(model, {
    reset(docs) {
      model.docs = [...docs];
    },
    find: (filter = {}) => query(() => model.docs.filter(sift(filter))),
    findOne: (filter = {}) =>
      query(() => model.docs.find(sift(filter)) ?? null),
    findById: (id) =>
      query(() => model.docs.find((d) => sameId(d, id)) ?? null),
    countDocuments: async (filter = {}) =>
      model.docs.filter(sift(filter)).length,
    findByIdAndDelete: async (id) => {
      const index = model.docs.findIndex((d) => sameId(d, id));
      return index === -1 ? null : model.docs.splice(index, 1)[0];
    },
    // Applied when the query is awaited. Answers with the updated doc.
    findByIdAndUpdate: (id, update = {}) =>
      query(() => {
        const index = model.docs.findIndex((d) => sameId(d, id));
        if (index === -1) return null;
        model.docs[index] = applyUpdate(model.docs[index], update);
        return model.docs[index];
      }),
    updateOne: async (filter = {}, update = {}) => {
      const index = model.docs.findIndex(sift(filter));
      if (index !== -1) model.docs[index] = applyUpdate(model.docs[index], update);
      return { acknowledged: true, matchedCount: index === -1 ? 0 : 1 };
    },
  });
  return model;
}

// $set, $push and $pull on top-level fields, which is all the routes under test
// use. $pull matches array items with sift, as MongoDB matches them.
function applyUpdate(stored, update) {
  const doc = { ...stored, ...update.$set };
  for (const [field, item] of Object.entries(update.$push || {})) {
    doc[field] = [...(doc[field] || []), item];
  }
  for (const [field, match] of Object.entries(update.$pull || {})) {
    doc[field] = (doc[field] || []).filter((item) => !sift(match)(item));
  }
  return doc;
}

// Replaces the id at `parts` (a dotted path, which may pass through arrays,
// like 'churchAssignments.role') with the document it names.
function replaceRef(holder, parts, resolve) {
  const [head, ...rest] = parts;
  const value = holder[head];
  if (value == null) return;
  const step = (item) => {
    if (rest.length === 0) return resolve(item);
    const copy = { ...item };
    replaceRef(copy, rest, resolve);
    return copy;
  };
  holder[head] = Array.isArray(value) ? value.map(step) : step(value);
}

// Keeps _id and the fields a select names ('name email', 'banner.url'); a select
// of exclusions ('-password') drops those fields instead. One that adds a hidden
// field ('+token') or is an object keeps everything.
function pickFields(found, select) {
  const fields = typeof select === 'string' ? select.split(/\s+/).filter(Boolean) : [];
  if (fields.length === 0 || fields.some((field) => field.startsWith('+'))) return { ...found };
  if (fields.every((field) => field.startsWith('-'))) {
    const copy = { ...found };
    for (const field of fields) delete copy[field.slice(1)];
    return copy;
  }
  const picked = { _id: found._id };
  for (const field of fields) copyPath(found, picked, field.split('.'));
  return picked;
}

function copyPath(from, to, [head, ...rest]) {
  const value = from[head];
  if (value === undefined) return;
  if (rest.length === 0 || value === null || typeof value !== 'object' || Array.isArray(value)) {
    to[head] = value;
    return;
  }
  to[head] = to[head] ?? {};
  copyPath(value, to[head], rest);
}

function populateInto(model, doc, arg) {
  const path = typeof arg === 'string' ? arg : arg.path;
  for (const name of path.split(/\s+/).filter(Boolean)) {
    const target = model.refs[name];
    if (!target) continue;
    replaceRef(doc, name.split('.'), (id) => {
      const found = target.docs.find((d) => sameId(d, id));
      if (!found) return id;
      const populated = pickFields(found, typeof arg === 'object' ? arg.select : undefined);
      if (typeof arg === 'object' && arg.populate) {
        populateInto(target, populated, arg.populate);
      }
      return populated;
    });
  }
}

module.exports = { fakeModel };
