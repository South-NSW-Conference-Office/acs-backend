// The "acs" ESLint plugin: one rule per bug we shipped and fixed. Register: lint/BUG-RULES.md.
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const doc = (commits, description) => ({ description, url: `fix: ${commits}` });

const propertyName = (member) =>
  member.computed ? (member.property.type === 'Literal' ? member.property.value : null) : member.property.name;

const calleeName = (call) => {
  const callee = call.callee;
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression') return propertyName(callee);
  return null;
};

const stringValue = (node) => {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
};

const isFunction = (node) =>
  ['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(node?.type);

const REMOVED_PATH = /^[-+]?organizations\./;

const looksLikeUser = (node) =>
  (node.type === 'Identifier' && /[uU]ser$/.test(node.name)) ||
  (node.type === 'MemberExpression' && /[uU]ser$/.test(propertyName(node) ?? ''));

const noUserOrganizations = {
  meta: {
    type: 'problem',
    docs: doc('fc378f6, aa2ecb6, 21dc36e, 81cdf62, 6284d4b', 'Users have no organizations field.'),
    messages: {
      read: "`organizations` was removed from the User schema, so this is always undefined. Use authorizationService.isSuperAdmin(user) for super-admin checks and the user's teamAssignments / union/conference/churchAssignments for roles.",
      path: "'{{path}}' is not a User schema path (organizations was removed). Query or populate teamAssignments / union/conference/churchAssignments instead.",
    },
    schema: [],
  },
  create(context) {
    const checkPath = (node) => {
      const text = stringValue(node);
      const path = text?.split(/\s+/).find((part) => REMOVED_PATH.test(part));
      if (path) context.report({ node, messageId: 'path', data: { path } });
    };
    return {
      MemberExpression(node) {
        if (propertyName(node) === 'organizations' && looksLikeUser(node.object)) {
          context.report({ node, messageId: 'read' });
        }
      },
      CallExpression(node) {
        const name = calleeName(node);
        if (node.callee.type !== 'MemberExpression' || (name !== 'populate' && name !== 'select')) return;
        for (const arg of node.arguments) {
          checkPath(arg);
          if (arg.type === 'ObjectExpression') {
            const path = arg.properties.find((p) => p.type === 'Property' && (p.key.name ?? p.key.value) === 'path');
            if (path) checkPath(path.value);
          }
        }
      },
      Property(node) {
        if (node.parent.type !== 'ObjectExpression' || node.computed) return;
        if (REMOVED_PATH.test(stringValue(node.key) ?? '')) checkPath(node.key);
      },
    };
  },
};

const noObjectIdIsValid = {
  meta: {
    type: 'problem',
    docs: doc('6c9e95e', 'Tell an ObjectId from a name with isObjectIdHex, not ObjectId.isValid.'),
    messages: {
      isValid: "ObjectId.isValid accepts any 12-character string, so the role name 'church_admin' passed as an id. Use isObjectIdHex from utils/objectId.js (24 hex characters).",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const name = calleeName(node);
        const isValidOnObjectId =
          name === 'isValid' &&
          node.callee.type === 'MemberExpression' &&
          ((node.callee.object.type === 'Identifier' && node.callee.object.name === 'ObjectId') ||
            (node.callee.object.type === 'MemberExpression' && propertyName(node.callee.object) === 'ObjectId'));
        if (isValidOnObjectId || name === 'isValidObjectId') context.report({ node, messageId: 'isValid' });
      },
    };
  },
};

const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);

const callsAuthorize = (node) => {
  if (node.type === 'ArrayExpression') return node.elements.some((element) => element && callsAuthorize(element));
  return node.type === 'CallExpression' && /^authorize/.test(calleeName(node) ?? '');
};

const authorizeBeforeUserPermissions = {
  meta: {
    type: 'problem',
    docs: doc('c18349d', 'A route that reads req.userPermissions runs authorize() first.'),
    messages: {
      missing: "Only authorize() sets req.userPermissions, and this route does not run it first, so this reads undefined. Add authorize('<permission>') before this handler.",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (propertyName(node) !== 'userPermissions') return;
        const ancestors = context.sourceCode.getAncestors(node);
        for (let i = ancestors.length - 1; i > 0; i--) {
          const call = ancestors[i - 1];
          if (call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression') continue;
          if (!ROUTE_METHODS.has(calleeName(call)) || stringValue(call.arguments[0]) === null) continue;
          const index = call.arguments.indexOf(ancestors[i]);
          if (index < 1) continue;
          if (!call.arguments.slice(0, index).some(callsAuthorize)) context.report({ node, messageId: 'missing' });
          return;
        }
      },
    };
  },
};

const ERROR_PARAM = /^err(or)?$/;

const errorHandlerHasFourParams = {
  meta: {
    type: 'problem',
    docs: doc('3a1f3bc', 'Express error handlers take (err, req, res, next).'),
    messages: {
      params: 'Express treats only a 4-parameter function as an error handler; with fewer it is skipped as normal middleware and errors never reach it. Declare (err, req, res, next), even if next is unused.',
    },
    schema: [],
  },
  create(context) {
    const named = new Map();
    const exported = new Set();
    const report = (fn) => {
      if (isFunction(fn) && fn.params.length < 4 && ERROR_PARAM.test(fn.params[0]?.name ?? '')) {
        context.report({ node: fn, messageId: 'params' });
      }
    };
    const isExportTarget = (node) =>
      (node.type === 'MemberExpression' && node.object.type === 'Identifier' && node.object.name === 'module' && propertyName(node) === 'exports') ||
      (node.type === 'MemberExpression' && node.object.type === 'Identifier' && node.object.name === 'exports') ||
      (node.type === 'MemberExpression' && isExportTarget(node.object));
    const exportValue = (value) => {
      if (value.type === 'Identifier') exported.add(value.name);
      else if (value.type === 'ObjectExpression') {
        for (const p of value.properties) if (p.type === 'Property') exportValue(p.value);
      } else report(value);
    };
    return {
      FunctionDeclaration(node) {
        if (node.id) named.set(node.id.name, node);
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && isFunction(node.init)) named.set(node.id.name, node.init);
      },
      AssignmentExpression(node) {
        if (isExportTarget(node.left)) exportValue(node.right);
      },
      CallExpression(node) {
        if (node.callee.type === 'MemberExpression' && calleeName(node) === 'use') node.arguments.forEach(report);
      },
      'Program:exit'() {
        for (const name of exported) if (named.has(name)) report(named.get(name));
      },
    };
  },
};

// Loads models/*.js once (schemas only, no database) and returns mongoose's model table.
let loadedModels;
const mongooseModels = () => {
  if (loadedModels) return loadedModels;
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const require = createRequire(path.join(repo, 'package.json'));
  for (const file of readdirSync(path.join(repo, 'models'))) if (file.endsWith('.js')) require(path.join(repo, 'models', file));
  loadedModels = require('mongoose').models;
  return loadedModels;
};

const hasPath = (schema, name) => {
  if (['_id', 'id', '__v'].includes(name) || schema.path(name) || schema.virtualpath(name)) return true;
  if (schema.pathType(name) !== 'adhocOrUndefined') return true;
  const parts = name.split('.');
  for (let i = parts.length - 1; i > 0; i--) {
    const parent = schema.path(parts.slice(0, i).join('.'));
    if (parent?.schema) return hasPath(parent.schema, parts.slice(i).join('.'));
    if (parent?.instance === 'Mixed') return true;
  }
  return false;
};

const refOf = (schema, name) => {
  const schemaType = schema.path(name);
  return schemaType?.options?.ref ?? schemaType?.caster?.options?.ref ?? null;
};

const QUERY_METHODS = new Set(['find', 'findOne', 'findById', 'findOneAndUpdate', 'findByIdAndUpdate', 'findOneAndDelete', 'findByIdAndDelete', 'where']);
const DOCUMENT_METHODS = new Set(['findOne', 'findById', 'findOneAndUpdate', 'findByIdAndUpdate']);

const mongoosePaths = {
  meta: {
    type: 'problem',
    docs: doc('6b9dd0f, 77cfda5, 7663391', 'select() and populate() name paths that are in the model schema.'),
    messages: {
      missing: "{{model}} has no path '{{name}}', so {{method}}() gets nothing for it (populating a missing path throws). Use a path from models/{{model}}.js.",
    },
    schema: [],
  },
  create(context) {
    const models = mongooseModels();
    const modelVariables = new Map();
    const check = (node, model, method, text) => {
      for (const name of (text ?? '').split(/\s+/).filter(Boolean).map((part) => part.replace(/^[-+]/, ''))) {
        if (!hasPath(models[model].schema, name)) context.report({ node, messageId: 'missing', data: { model, name, method } });
      }
    };
    // The model at the root of a call chain such as Model.find(...).populate(...).
    const chainModel = (start, methods) => {
      for (let node = start; node?.type === 'CallExpression' && node.callee.type === 'MemberExpression'; node = node.callee.object) {
        const root = node.callee.object;
        if (root.type === 'Identifier' && methods.has(propertyName(node.callee))) return modelVariables.get(root.name);
      }
      return undefined;
    };
    const queryModel = (call) => chainModel(call.callee.object, QUERY_METHODS);
    // The model of a loaded document, for doc.populate(...): a variable declared
    // once as `new Model(...)` or `await Model.findById(...)` (or another
    // single-document query) and never reassigned.
    const documentModel = (identifier) => {
      let variable;
      for (let scope = context.sourceCode.getScope(identifier); scope && !variable; scope = scope.upper) variable = scope.set.get(identifier.name);
      if (variable?.defs.length !== 1 || variable.defs[0].type !== 'Variable') return undefined;
      if (variable.references.some((reference) => reference.isWrite() && !reference.init)) return undefined;
      let init = variable.defs[0].node.init;
      if (init?.type === 'AwaitExpression') init = init.argument;
      if (init?.type === 'NewExpression' && init.callee.type === 'Identifier') return modelVariables.get(init.callee.name);
      return chainModel(init, DOCUMENT_METHODS);
    };
    // A populate argument: 'a b', { path, select, populate }, or an array of them.
    // A nested populate is checked against the model the outer path refers to.
    const checkPopulate = (node, model, spec, select) => {
      if (spec?.type === 'ArrayExpression') return spec.elements.forEach((element) => checkPopulate(node, model, element));
      const option = (key) =>
        spec?.type === 'ObjectExpression' ? spec.properties.find((p) => p.type === 'Property' && (p.key.name ?? p.key.value) === key)?.value : undefined;
      const target = stringValue(spec?.type === 'ObjectExpression' ? option('path') : spec);
      const fields = stringValue(spec?.type === 'ObjectExpression' ? option('select') : select);
      check(node, model, 'populate', target);
      for (const name of (target ?? '').split(/\s+/).filter(Boolean)) {
        const ref = hasPath(models[model].schema, name) ? refOf(models[model].schema, name) : null;
        if (!ref || !models[ref]) continue;
        check(node, ref, 'populate', fields);
        if (option('populate')) checkPopulate(node, ref, option('populate'));
      }
    };
    return {
      VariableDeclarator(node) {
        const source = node.init?.type === 'CallExpression' && calleeName(node.init) === 'require' ? stringValue(node.init.arguments[0]) : null;
        const model = source?.match(/(?:^|\/)models\/(\w+)$/)?.[1];
        if (node.id.type === 'Identifier' && models[model]) modelVariables.set(node.id.name, model);
      },
      CallExpression(node) {
        const method = calleeName(node);
        if (node.callee.type !== 'MemberExpression' || (method !== 'select' && method !== 'populate')) return;
        const receiver = node.callee.object;
        const model =
          queryModel(node) ?? (method === 'populate' && receiver.type === 'Identifier' ? documentModel(receiver) : undefined);
        if (!model) return;
        const [first, second] = node.arguments;
        if (method === 'select') return check(node, model, method, stringValue(first));
        checkPopulate(node, model, first, second);
      },
    };
  },
};

// Super admin was decided four ways: the isSuperAdmin flag alone, a super_admin role
// name, hierarchy level 0 (which union_admin shares) and authorizationService. Each
// gave a different answer for the same person.
const SUPER_ADMIN = 'super_admin';
const FLAG = 'isSuperAdmin';

const keyName = (node) => (node?.type === 'Identifier' ? node.name : stringValue(node));
const memberName = (member) => (member.computed ? stringValue(member.property) : member.property.name);

const isWrite = (node) =>
  (node.parent.type === 'AssignmentExpression' && node.parent.left === node && node.parent.operator === '=') ||
  (node.parent.type === 'UnaryExpression' && node.parent.operator === 'delete');

const isServiceCall = (node) =>
  node.parent.type === 'CallExpression' &&
  node.parent.callee === node &&
  (node.object.type === 'ThisExpression' || (node.object.type === 'Identifier' && node.object.name === 'authorizationService'));

const LEVEL_NAME = /level$/i;
const unwrap = (node) => (node?.type === 'ChainExpression' ? node.expression : node);
const isLevel = (node) => {
  const n = unwrap(node?.type === 'AwaitExpression' ? node.argument : node);
  if (n?.type === 'Identifier') return LEVEL_NAME.test(n.name);
  if (n?.type === 'MemberExpression') return LEVEL_NAME.test(memberName(n) ?? '');
  if (n?.type === 'CallExpression') return calleeName(n) === 'getUserHighestLevel';
  return false;
};
const isZero = (node) => node?.type === 'Literal' && node.value === 0;

const superAdminViaService = {
  meta: {
    type: 'problem',
    docs: doc('pending (claude/one-super-admin-check)', 'Decide super admin with authorizationService.isSuperAdmin(user).'),
    messages: {
      flag: 'The isSuperAdmin flag misses super admins by role assignment. Use authorizationService.isSuperAdmin(user). (Only routes/superAdmin.js, which grants and revokes the flag, uses hasSuperAdminFlag.)',
      roleName: "Comparing with 'super_admin' misses the isSuperAdmin flag (or, on a Role, use authorizationService.isSuperAdminRole(role)). Use authorizationService.isSuperAdmin(user).",
      levelZero: 'Hierarchy level 0 is super_admin and union_admin alike, so this lets union admins in. Use authorizationService.isSuperAdmin(user) for super admins, or compare hierarchy paths for "top of the hierarchy".',
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (memberName(node) !== FLAG || isWrite(node) || isServiceCall(node)) return;
        context.report({ node, messageId: 'flag' });
      },
      // const { isSuperAdmin } = user, function params, nested and assignment patterns.
      'ObjectPattern > Property'(node) {
        if (keyName(node.key) === FLAG) context.report({ node, messageId: 'flag' });
      },
      // user.get('isSuperAdmin'), _.get(user, 'isSuperAdmin')
      CallExpression(node) {
        if (calleeName(node) === 'get' && node.arguments.some((arg) => stringValue(arg) === FLAG)) {
          context.report({ node, messageId: 'flag' });
        }
        const listed = node.callee.type === 'MemberExpression' && node.callee.object.type === 'ArrayExpression' ? node.callee.object.elements : [];
        if (calleeName(node) === 'includes' && [...node.arguments, ...listed].some((arg) => stringValue(arg) === SUPER_ADMIN)) {
          context.report({ node, messageId: 'roleName' });
        }
      },
      SwitchCase(node) {
        if (stringValue(node.test) === SUPER_ADMIN) context.report({ node, messageId: 'roleName' });
      },
      BinaryExpression(node) {
        if (['==', '===', '!=', '!=='].includes(node.operator)) {
          if (stringValue(node.left) === SUPER_ADMIN || stringValue(node.right) === SUPER_ADMIN) {
            context.report({ node, messageId: 'roleName' });
            return;
          }
        }
        if (['==', '===', '!=', '!==', '<', '<=', '>', '>='].includes(node.operator)) {
          if ((isZero(node.left) && isLevel(node.right)) || (isZero(node.right) && isLevel(node.left))) {
            context.report({ node, messageId: 'levelZero' });
          }
        }
      },
    };
  },
};

// middleware/hierarchicalAuth.js and routes/superAdmin.js carried their own
// authenticateToken / requireSuperAdmin / validateOrganizationContext. The copies
// drifted: one requireSuperAdmin let union admins in, two refused super admins by role.
const ONE_OWNER = new Set(['authenticateToken', 'requireSuperAdmin', 'validateOrganizationContext']);
// requireSuperAdminRole, ensureSuperAdmin, checkSuperAdmin, isSuperAdmin, superAdminOnly...
const GATE_NAME = /^((require|ensure|check|verify|assert|is|has|only)_?)?super_?admin(_?(only|role|access|gate|required))?$/i;
const isGateName = (name) => typeof name === 'string' && (ONE_OWNER.has(name) || GATE_NAME.test(name));

const requireSource = (node) =>
  node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require'
    ? stringValue(node.arguments[0])
    : null;

const authMiddlewareFromAuthJs = {
  meta: {
    type: 'problem',
    docs: doc('bd60bc8, pending (claude/one-super-admin-check)', 'Sign-in and the super-admin gate come from middleware/auth.js only.'),
    messages: {
      copy: "'{{name}}' is another sign-in or super-admin gate. Use authenticateToken / requireSuperAdmin from middleware/auth.js, or authorizationService.isSuperAdmin(user).",
      import: "Import '{{name}}' from middleware/auth.js, its only home.",
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename ?? context.getFilename();
    const isAuthModule = (source) => {
      if (source.startsWith('.')) {
        const resolved = path.resolve(path.dirname(filename), source).replace(/\\/g, '/');
        return /\/middleware\/auth(\.js)?$/.test(resolved);
      }
      return /(^|\/)middleware\/auth(\.js)?$/.test(source);
    };
    const otherModules = new Set(); // identifiers bound to require() of another module
    const copy = (node, name) => context.report({ node, messageId: 'copy', data: { name } });
    const wrongImport = (node, name) => context.report({ node, messageId: 'import', data: { name } });
    const fromOtherModule = (object) =>
      (object.type === 'Identifier' && otherModules.has(object.name)) ||
      (requireSource(object) !== null && !isAuthModule(requireSource(object)));
    return {
      FunctionDeclaration(node) {
        if (isGateName(node.id?.name)) copy(node.id, node.id.name);
      },
      FunctionExpression(node) {
        if (isGateName(node.id?.name)) copy(node.id, node.id.name);
      },
      VariableDeclarator(node) {
        const source = requireSource(node.init);
        if (node.id.type === 'Identifier') {
          if (source !== null && !isAuthModule(source)) otherModules.add(node.id.name);
          if (isFunction(node.init) && isGateName(node.id.name)) copy(node.id, node.id.name);
          return;
        }
        if (node.id.type !== 'ObjectPattern' || source === null || isAuthModule(source)) return;
        for (const prop of node.id.properties) {
          const name = keyName(prop.key);
          if (ONE_OWNER.has(name)) wrongImport(prop, name);
        }
      },
      // exports.requireSuperAdmin = (req, res, next) => ...
      AssignmentExpression(node) {
        if (node.left.type === 'MemberExpression' && isFunction(node.right) && isGateName(memberName(node.left))) {
          copy(node.left, memberName(node.left));
        }
      },
      // module.exports = { authenticateToken: (req, res, next) => ... }, class methods
      Property(node) {
        if (node.parent.type === 'ObjectExpression' && isFunction(node.value) && isGateName(keyName(node.key))) {
          copy(node.key, keyName(node.key));
        }
      },
      MethodDefinition(node) {
        if (isGateName(keyName(node.key))) copy(node.key, keyName(node.key));
      },
      // hierarchicalAuth.requireSuperAdmin, require('../middleware/hierarchicalAuth').authenticateToken
      MemberExpression(node) {
        const name = memberName(node);
        if (ONE_OWNER.has(name) && fromOtherModule(node.object)) wrongImport(node, name);
      },
    };
  },
};

// --- no-request-body-as-update ---

const isRequestBody = (node) =>
  node?.type === 'MemberExpression' &&
  propertyName(node) === 'body' &&
  node.object.type === 'Identifier' &&
  /^req(uest)?$/.test(node.object.name);

const UPDATE_METHODS = new Set(['findByIdAndUpdate', 'findOneAndUpdate', 'updateOne', 'updateMany', 'update', 'replaceOne', 'findOneAndReplace']);

const isModelName = (node) => node?.type === 'Identifier' && /^[A-Z]/.test(node.name);

const noRequestBodyAsUpdate = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/auth-accounts)', 'Never write the request body to the database as it came.'),
    messages: {
      body: 'This writes every field the caller sent: a church admin set resetPasswordToken on the super admin through PUT /api/users/:userId and signed in as them. Copy the fields this route may change from req.body by name.',
    },
    schema: [],
  },
  create(context) {
    // req.body, a name bound to it, or a copy of it ({ ...req.body }, Object.assign({}, req.body)).
    const carriesBody = (node, seen = new Set()) => {
      if (!node) return false;
      if (isRequestBody(node)) return true;
      if (node.type === 'ObjectExpression') {
        return node.properties.some((p) => p.type === 'SpreadElement' && carriesBody(p.argument, seen));
      }
      if (node.type === 'CallExpression' && calleeName(node) === 'assign' && node.callee.object?.name === 'Object') {
        return node.arguments.some((arg) => carriesBody(arg, seen));
      }
      if (node.type === 'Identifier' && !seen.has(node.name)) {
        seen.add(node.name);
        let scope = context.sourceCode.getScope(node);
        while (scope) {
          const variable = scope.set.get(node.name);
          if (variable) {
            return variable.defs.some((def) => def.node.type === 'VariableDeclarator' && def.node.id.type === 'Identifier' && carriesBody(def.node.init, seen));
          }
          scope = scope.upper;
        }
      }
      return false;
    };
    const check = (node) => {
      if (carriesBody(node)) context.report({ node, messageId: 'body' });
    };
    return {
      Property(node) {
        if (['$set', '$setOnInsert'].includes(keyName(node.key))) check(node.value);
      },
      CallExpression(node) {
        const name = calleeName(node);
        if (node.callee.type !== 'MemberExpression') return;
        if (UPDATE_METHODS.has(name) && isModelName(node.callee.object)) check(node.arguments[1]);
        else if (['create', 'insertMany'].includes(name) && isModelName(node.callee.object)) check(node.arguments[0]);
        else if (name === 'set' && node.arguments.length === 1) check(node.arguments[0]);
        else if (name === 'assign' && node.callee.object.name === 'Object' && node.arguments[0]?.type !== 'ObjectExpression') {
          node.arguments.slice(1).forEach(check);
        }
      },
      NewExpression(node) {
        if (isModelName(node.callee)) check(node.arguments[0]);
      },
    };
  },
};

// --- password-policy-on-write ---

const PASSWORD_CHECKS = new Set(['validatePassword', 'comparePassword']);

const passwordPolicyOnWrite = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/auth-accounts)', 'A password taken from the request is checked against the password rules.'),
    messages: {
      unchecked: 'This function takes a password from the request and never checks it: POST /api/users created accounts with "123456". Call validatePassword (config/security.js) before storing it, or comparePassword when signing in.',
    },
    schema: [],
  },
  create(context) {
    const reads = new Map();
    const checked = new Set();
    const enclosing = (node) => context.sourceCode.getAncestors(node).reverse().find(isFunction);
    const read = (node) => {
      const fn = enclosing(node);
      if (!fn) return;
      if (!reads.has(fn)) reads.set(fn, []);
      reads.get(fn).push(node);
    };
    return {
      MemberExpression(node) {
        if (propertyName(node) === 'password' && isRequestBody(node.object)) read(node);
      },
      VariableDeclarator(node) {
        if (!isRequestBody(node.init) || node.id.type !== 'ObjectPattern') return;
        const password = node.id.properties.find((p) => p.type === 'Property' && keyName(p.key) === 'password');
        if (password) read(password);
      },
      CallExpression(node) {
        if (!PASSWORD_CHECKS.has(calleeName(node))) return;
        for (const fn of context.sourceCode.getAncestors(node).filter(isFunction)) checked.add(fn);
      },
      'Program:exit'() {
        for (const [fn, nodes] of reads) {
          if (!checked.has(fn)) for (const node of nodes) context.report({ node, messageId: 'unchecked' });
        }
      },
    };
  },
};

export const plugin = {
  meta: { name: 'eslint-plugin-acs', version: '1.0.0' },
  rules: {
    'no-user-organizations': noUserOrganizations,
    'no-objectid-isvalid': noObjectIdIsValid,
    'authorize-before-user-permissions': authorizeBeforeUserPermissions,
    'error-handler-has-four-params': errorHandlerHasFourParams,
    'mongoose-paths': mongoosePaths,
    'super-admin-via-service': superAdminViaService,
    'auth-middleware-from-auth-js': authMiddlewareFromAuthJs,
    'no-request-body-as-update': noRequestBodyAsUpdate,
    'password-policy-on-write': passwordPolicyOnWrite,
  },
};

export const ruleConfig = Object.fromEntries(Object.keys(plugin.rules).map((name) => [`acs/${name}`, 'error']));
