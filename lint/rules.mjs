// The "acs" ESLint plugin: one rule per bug we shipped and fixed. Register: lint/BUG-RULES.md.
import { readdirSync, readFileSync } from 'node:fs';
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

// routes/roles.js decided "super admin" from user.permissions?.includes('*'). Users
// have no permissions field, so the check was always false: any roles.update
// holder could switch off a system role, and super admins could edit nothing
// else on one. routes/permissions.js hid the system permissions the same way.
const noUserPermissions = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/rbac-roles)', 'Users have no permissions field.'),
    messages: {
      read: "Users have no `permissions` field, so this is always undefined. Use authorizationService.isSuperAdmin(user) for super admins, and req.userPermissions (set by authorize()) for the caller's permissions.",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (propertyName(node) === 'permissions' && looksLikeUser(node.object)) {
          context.report({ node, messageId: 'read' });
        }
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
    docs: doc('pending (claude/one-super-admin-check), pending (fix/auth-hierarchy-scope)', 'Decide super admin with authorizationService.isSuperAdmin(user).'),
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
        // getImplicitPermissions: switch (level) { case 0: '*' } gave union admins '*'.
        if (isZero(node.test) && isLevel(node.parent.discriminant)) context.report({ node, messageId: 'levelZero' });
      },
      // !userLevel is true for level 0, union_admin included.
      UnaryExpression(node) {
        if (node.operator === '!' && isLevel(node.argument)) context.report({ node, messageId: 'levelZero' });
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

// Hierarchy level 0 is union, and 0 is falsy. `levelMap[this.level] || 2` stored
// every custom union role at level 2 (church), so conference admins could give it;
// `creationLevels[type] || 4` and `role.hierarchyLevel || 4` made the same mistake
// before. A level, or a lookup that yields one, is defaulted with ??.
const yieldsLevel = (node) => {
  const n = unwrap(node);
  if (isLevel(n)) return true;
  return n?.type === 'MemberExpression' && n.computed && (isLevel(n.property) || /levels?(map)?$/i.test(n.object.name ?? ''));
};

const levelDefaultNullish = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/rbac-roles)', 'Default a hierarchy level with ??, not ||.'),
    messages: {
      or: 'Hierarchy level 0 (union) is falsy, so `||` turns it into {{fallback}}. Use `??`.',
    },
    schema: [],
  },
  create(context) {
    return {
      LogicalExpression(node) {
        if (node.operator !== '||' || !yieldsLevel(node.left)) return;
        if (node.right.type === 'Literal' && typeof node.right.value === 'number') {
          context.report({ node, messageId: 'or', data: { fallback: String(node.right.value) } });
        }
      },
    };
  },
};

// middleware/hierarchicalAuth.js and routes/superAdmin.js carried their own
// authenticateToken / requireSuperAdmin / validateOrganizationContext. The copies
// drifted: one requireSuperAdmin let union admins in, two refused super admins by role.
// validateOrganizationContext is gone (see no-context-header).
const ONE_OWNER = new Set(['authenticateToken', 'requireSuperAdmin']);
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

// Each resolver (super admin, highest level, hierarchy path, highest assignment,
// managed levels, org-level permissions) built its own list of a user's union,
// conference and church assignments, and none of them skipped one past its
// expiresAt. A conference_admin grant that expired a month ago still created
// churches. authorizationService.liveOrgAssignments(user) is the one list.
const ORG_ASSIGNMENT_ARRAYS = new Set(['unionAssignments', 'conferenceAssignments', 'churchAssignments']);
const assignmentArray = (node) => {
  let n = unwrap(node);
  if (n?.type === 'LogicalExpression') n = unwrap(n.left);
  return n?.type === 'MemberExpression' && ORG_ASSIGNMENT_ARRAYS.has(memberName(n));
};

const orgAssignmentsViaService = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/auth-hierarchy-scope)', 'Read org-level assignments through authorizationService.liveOrgAssignments(user).'),
    messages: {
      handBuilt:
        'A hand-built list of union/conference/church assignments keeps expired grants. Use authorizationService.liveOrgAssignments(user).',
    },
    schema: [],
  },
  create(context) {
    return {
      ArrayExpression(node) {
        const spread = node.elements.filter((el) => el?.type === 'SpreadElement' && assignmentArray(el.argument));
        if (spread.length >= 2) context.report({ node, messageId: 'handBuilt' });
      },
    };
  },
};

// authorizeHierarchical finds the entity to check in the URL params its source
// reads (middleware/hierarchicalAuth.js). /teams/church/:churchId and
// /services/church/:churchId named theirs :churchId, which it did not read, so it
// checked nothing and any signed-in user read any church's teams and archived
// services. The params come from the middleware itself, so the two never drift.
const hierarchicalTargetParams = () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = readFileSync(path.join(repo, 'middleware', 'hierarchicalAuth.js'), 'utf8');
  const start = source.indexOf('const authorizeHierarchical');
  const body = source.slice(start, source.indexOf('\nconst ', start + 1));
  return new Set([...body.matchAll(/req\.params\.(\w+)/g)].map((m) => m[1]));
};
const ROUTE_VERBS = new Set(['get', 'post', 'put', 'patch', 'delete']);

const hierarchicalAuthReadsParam = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/auth-hierarchy-scope)', 'authorizeHierarchical must find its target in the route path.'),
    messages: {
      unread:
        "authorizeHierarchical reads only :{{known}} from the URL, so it checks nothing on '{{path}}'. Rename the param or add it to middleware/hierarchicalAuth.js.",
    },
    schema: [],
  },
  create(context) {
    let targets;
    return {
      CallExpression(node) {
        if (node.callee.type !== 'MemberExpression' || !ROUTE_VERBS.has(calleeName(node))) return;
        const routePath = stringValue(node.arguments[0]);
        const params = routePath ? [...routePath.matchAll(/:(\w+)/g)].map((m) => m[1]) : [];
        if (params.length === 0) return;
        targets ??= hierarchicalTargetParams();
        if (params.some((p) => targets.has(p))) return;
        for (const arg of node.arguments.slice(1)) {
          if (arg.type !== 'CallExpression' || calleeName(arg) !== 'authorizeHierarchical') continue;
          if (stringValue(arg.arguments[0]) === 'create') continue;
          context.report({
            node: arg,
            messageId: 'unread',
            data: { path: routePath, known: [...targets].join(', :') },
          });
        }
      },
    };
  },
};

// authorizeWithTeam and authorizeTeamAccess took the team from the X-Team-Id
// header before the URL, and authorize() read X-Union-Id, X-Conference-Id and
// X-Church-Id. The caller sets headers, so a member of one team sent their own
// team in the header and read another union's member list. The entity being
// acted on comes from the URL. X-Organization-Id ran validateOrganizationContext,
// which called a method that never existed, so any /api/users request carrying it
// answered 500; nothing reads it now.
const CONTEXT_HEADER = /^x-(team|union|conference|church|organization)-id$/i;

const noContextHeader = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/auth-hierarchy-scope), pending (fix/rbac-followups)', 'Take the team, union, conference, church or organization from the URL, not a header.'),
    messages: {
      header:
        "'{{name}}' is set by the caller, so it cannot pick what is authorized. Take the entity from the URL (req.params) and check that one.",
    },
    schema: [],
  },
  create(context) {
    const report = (node, name) => context.report({ node, messageId: 'header', data: { name } });
    return {
      // req.headers['x-team-id']
      MemberExpression(node) {
        const name = node.computed ? stringValue(node.property) : null;
        if (name && CONTEXT_HEADER.test(name) && node.object.type === 'MemberExpression' && memberName(node.object) === 'headers') {
          report(node, name);
        }
      },
      // req.get('X-Team-Id'), req.header('x-team-id')
      CallExpression(node) {
        const name = stringValue(node.arguments[0]);
        if (name && CONTEXT_HEADER.test(name) && ['get', 'header'].includes(calleeName(node))) report(node, name);
      },
    };
  },
};

// A record lets go of an image with storageService.releaseImage(key, recordId),
// which deletes only what that record uploaded and the media library does not
// hold. Removing a gallery entry called deleteImage on whatever key the entry
// named, once another union's photo planted through the request body, and
// removing a team banner called deleteImage(key, true), which deleted the bytes
// and the MediaFile row of another union's library file. Only the media
// library's own routes delete a library file outright.
const OUTRIGHT_DELETES = new Set(['deleteImage', 'deleteImages', 'deleteFile']);

const releaseOwnedImages = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/rbac-services-media)', 'A record releases an image with releaseImage(key, recordId), never deletes it outright.'),
    messages: {
      outright:
        "{{name}} deletes any key it is given: another union's photo, or a media library file and its row. A record lets go of an image with storageService.releaseImage(key, record._id).",
      owner:
        'releaseImage needs the id of the record that held the key, so it deletes only what that record uploaded: releaseImage(key, record._id).',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type !== 'MemberExpression') return;
        const name = calleeName(node);
        if (OUTRIGHT_DELETES.has(name)) context.report({ node, messageId: 'outright', data: { name } });
        else if (name === 'releaseImage' && node.arguments.length < 2) context.report({ node, messageId: 'owner' });
      },
    };
  },
};

// A media file named in the request goes on a record only if the caller may use
// it: findUsableMedia(req.user, id) (services/mediaAccess.js). PUT
// /api/teams/:teamId/banner/media, the team profile photo, church, conference and
// admin service banner routes loaded any id the body named, so a team leader put
// another union's library file on their own team, and removing the banner then
// deleted it.
const REQUEST_PARTS = new Set(['body', 'params', 'query']);
const isRequestPart = (node) =>
  node?.type === 'MemberExpression' &&
  REQUEST_PARTS.has(propertyName(node)) &&
  node.object.type === 'Identifier' &&
  /^req(uest)?$/.test(node.object.name);

const mediaUsableByCaller = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/rbac-services-media)', 'Load a media file named in the request with findUsableMedia.'),
    messages: {
      any: "This loads any media file the request names, another union's included. Load it with findUsableMedia(req.user, id) from services/mediaAccess.js: the caller's own files, or any for a super admin.",
    },
    schema: [],
  },
  create(context) {
    // req.body / req.params / req.query, a member of one, an object holding one,
    // or a name bound to any of those (destructuring included).
    const fromRequest = (node, seen = new Set()) => {
      if (!node) return false;
      if (isRequestPart(node)) return true;
      if (node.type === 'MemberExpression') return fromRequest(node.object, seen);
      if (node.type === 'ObjectExpression') {
        return node.properties.some((p) => p.type === 'Property' && fromRequest(p.value, seen));
      }
      if (node.type === 'Identifier' && !seen.has(node.name)) {
        seen.add(node.name);
        let scope = context.sourceCode.getScope(node);
        while (scope) {
          const variable = scope.set.get(node.name);
          if (variable) {
            return variable.defs.some((def) => def.node.type === 'VariableDeclarator' && fromRequest(def.node.init, seen));
          }
          scope = scope.upper;
        }
      }
      return false;
    };
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier' || callee.object.name !== 'MediaFile') return;
        if (!['findById', 'findOne', 'find'].includes(calleeName(node))) return;
        if (fromRequest(node.arguments[0])) context.report({ node, messageId: 'any' });
      },
    };
  },
};

// Team types, service types, permissions, site pages and testimonies are one
// catalogue for every union: no union, conference or church on them. authorize()
// drops the scope suffix, so authorize('teams.manage') let a conference admin's
// 'teams.manage:subordinate' ("the teams below me") rename, switch off and delete
// the team types every union uses. A catalogue has no branch to scope a grant to,
// so its writes never stand on a branch-scoped permission.
const CATALOGUE_MODULE = /(^|\/)(models\/(TeamType|ServiceType|PageContent|PageContentVersion|Permission|PermissionCategory|Testimony)|services\/serviceTypeService)(\.js)?$/;
const BRANCH_RESOURCES = new Set(['unions', 'conferences', 'churches', 'teams', 'services', 'users', 'organizations']);
const WRITE_VERBS = new Set(['post', 'put', 'patch', 'delete']);

const catalogueWriteNotBranchScoped = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/rbac-shared-catalogues)', 'A write to a system-wide catalogue is not gated by a branch-scoped permission.'),
    messages: {
      scoped:
        "authorize('{{permission}}') drops the scope, so '{{resource}}.<action>:subordinate' or ':own' passes, and {{catalogue}} has no union, conference or church to scope to. Gate this write with requireSuperAdmin.",
    },
    schema: [],
  },
  create(context) {
    const catalogues = new Set(); // identifiers bound to require() of a catalogue module
    const writes = []; // router.post/put/patch/delete(...) calls, checked once every require is seen
    const branchPermission = (arg) => {
      if (arg.type !== 'CallExpression' || !/^authorize/.test(calleeName(arg) ?? '')) return null;
      const permission = stringValue(arg.arguments[0]);
      const resource = permission?.split('.')[0];
      return resource && BRANCH_RESOURCES.has(resource) ? { permission, resource } : null;
    };
    return {
      VariableDeclarator(node) {
        const source = requireSource(node.init);
        if (source !== null && CATALOGUE_MODULE.test(source) && node.id.type === 'Identifier') catalogues.add(node.id.name);
      },
      CallExpression(node) {
        if (node.callee.type === 'MemberExpression' && WRITE_VERBS.has(calleeName(node))) writes.push(node);
      },
      'Program:exit'() {
        if (catalogues.size === 0) return;
        const uses = new RegExp(`\\b(${[...catalogues].join('|')})\\b`);
        for (const call of writes) {
          const gates = call.arguments.filter(branchPermission);
          const catalogue = call.arguments
            .filter((arg) => !gates.includes(arg))
            .map((arg) => context.sourceCode.getText(arg).match(uses)?.[1])
            .find(Boolean);
          if (!catalogue) continue;
          for (const gate of gates) context.report({ node: gate, messageId: 'scoped', data: { ...branchPermission(gate), catalogue } });
        }
      },
    };
  },
};

// --- team-row-needs-can-add-to-team ---

// The team routes asked only whether the caller managed the team, never whether
// they may put this user in it: a team leader made a super admin and other
// unions' admins members, and a church admin adopted any role-less account by
// adding it to a team. Flags a function that writes a team membership onto a
// user (team.addMember, teamAssignments.push, $push/$addToSet of
// teamAssignments) and never calls canAddToTeam. models/ holds the primitives.
const ROW_PUSH = new Set(['$push', '$addToSet']);

const teamRowNeedsCanAddToTeam = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/rbac-user-authority)', 'Whoever puts a user in a team checks they may add that user.'),
    messages: {
      unchecked:
        "This puts a user in a team without asking authorizationService.canAddToTeam(caller, user, team). Managing the team is no say over the person: a team leader made a super admin and other unions' admins members.",
    },
    schema: [],
  },
  create(context) {
    const writes = new Map();
    const checked = new Set();
    const write = (node) => {
      const fn = context.sourceCode.getAncestors(node).reverse().find(isFunction) ?? null;
      if (!writes.has(fn)) writes.set(fn, []);
      writes.get(fn).push(node);
    };
    return {
      CallExpression(node) {
        const name = calleeName(node);
        if (name === 'canAddToTeam') {
          for (const fn of context.sourceCode.getAncestors(node).filter(isFunction)) checked.add(fn);
        } else if (name === 'addMember') {
          write(node);
        } else if (
          name === 'push' &&
          node.callee.type === 'MemberExpression' &&
          node.callee.object.type === 'MemberExpression' &&
          propertyName(node.callee.object) === 'teamAssignments'
        ) {
          write(node);
        }
      },
      Property(node) {
        if (
          ROW_PUSH.has(keyName(node.key)) &&
          node.value.type === 'ObjectExpression' &&
          node.value.properties.some((p) => p.type === 'Property' && keyName(p.key) === 'teamAssignments')
        ) {
          write(node);
        }
      },
      'Program:exit'() {
        for (const [fn, nodes] of writes) {
          if (!checked.has(fn)) for (const node of nodes) context.report({ node, messageId: 'unchecked' });
        }
      },
    };
  },
};

// --- team-row-elem-match ---

// Team.getMembers matched { 'teamAssignments.teamId': team, 'teamAssignments.role':
// role }. Each dotted key matches on any row, and nothing asked the status, so a
// pending invitee was listed and counted as a member, and leading another team
// made a plain member this team's leader. Flags a dotted teamAssignments key in a
// filter (an object literal, or a key set on one); name the row once with
// teamAssignments: { $elemMatch: {...} }, or activeMembersOf (utils/teamRoles.js).
const TEAM_ROW_PATH = /^teamAssignments\.[A-Za-z_]\w*$/; // a row field, not an index (teamAssignments.0)
const NOT_FILTERS = new Set(['sort', 'select', 'populate']);

const teamRowElemMatch = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/rbac-followups)', 'Match a team row with one $elemMatch.'),
    messages: {
      dotted:
        "'{{path}}' matches on any of the user's team rows, so each condition can come from a different row and a pending invitation counts. Use teamAssignments: { $elemMatch: { teamId, status, ... } }, or activeMembersOf(teamId, role) from utils/teamRoles.js for a team's members.",
    },
    schema: [],
  },
  create(context) {
    const report = (node, path) => context.report({ node, messageId: 'dotted', data: { path } });
    return {
      Property(node) {
        const path = node.computed ? null : keyName(node.key);
        if (!path || !TEAM_ROW_PATH.test(path) || node.parent.type !== 'ObjectExpression') return;
        const holder = node.parent.parent;
        if (holder?.type === 'CallExpression' && holder.arguments.includes(node.parent) && NOT_FILTERS.has(calleeName(holder))) return;
        report(node.key, path);
      },
      // query['teamAssignments.role'] = role
      AssignmentExpression(node) {
        const path = node.left.type === 'MemberExpression' && node.left.computed ? stringValue(node.left.property) : null;
        if (path && TEAM_ROW_PATH.test(path)) report(node.left, path);
      },
    };
  },
};

// --- team-roles-one-list ---

// The admin panel offers the team role communications. routes/users.js and
// models/Role.js knew it, but the User schema's list held only leader,
// coordinator and member, so adding a herald failed validation. Each list of
// team roles was its own copy. Flags an array of two or more team role words, or
// an object keyed by two or more; take TEAM_ROLES, TEAM_ROLE_RANK or
// SERVICE_TEAM_ROLES from utils/teamRoles.js.
const TEAM_ROLE_WORDS = new Set(['leader', 'coordinator', 'communications', 'member']);

const teamRolesOneList = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/rbac-followups)', 'Team roles come from utils/teamRoles.js.'),
    messages: {
      copy: 'This is another list of team roles. Copies drift: the User schema refused communications, which the admin panel offers. Use TEAM_ROLES, TEAM_ROLE_RANK or SERVICE_TEAM_ROLES from utils/teamRoles.js.',
    },
    schema: [],
  },
  create(context) {
    const many = (names) => names.filter((name) => TEAM_ROLE_WORDS.has(name)).length >= 2;
    return {
      ArrayExpression(node) {
        if (many(node.elements.map(stringValue))) context.report({ node, messageId: 'copy' });
      },
      ObjectExpression(node) {
        const keys = node.properties.filter((p) => p.type === 'Property' && !p.computed).map((p) => keyName(p.key));
        if (many(keys)) context.report({ node, messageId: 'copy' });
      },
    };
  },
};

// --- member-exists ---

// routes/assignments.js called authorizationService.canAccessUser,
// middleware/auth.js called authorizationService.validateOrganizationContext and
// routes/roles.js read Role.defaultRoles. None exists, so viewing a user's
// assignments, any /api/users request with an X-Organization-Id header and
// resetting a role all answered 500. Flags reading a name the module does not
// have, on a variable bound to require() of a model or of the authorization
// services. The modules are loaded as mongoose-paths loads the models: no
// database.
const CHECKED_SERVICES = /(?:^|\/)services\/(authorizationService|hierarchicalAuthService)(?:\.js)?$/;
const MODEL_PATH = /(?:^|\/)models\/(\w+)(?:\.js)?$/;

let loadedServices;
const authorizationServices = () => {
  if (loadedServices) return loadedServices;
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const require = createRequire(path.join(repo, 'package.json'));
  loadedServices = Object.fromEntries(
    ['authorizationService', 'hierarchicalAuthService'].map((name) => [name, require(path.join(repo, 'services', `${name}.js`))])
  );
  return loadedServices;
};

const memberExists = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/rbac-followups)', 'A model or authorization service has the member read on it.'),
    messages: {
      missing: "{{module}} has no '{{name}}', so this is undefined and calling it throws (the route answers 500). Use one it has.",
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename ?? context.getFilename();
    const moduleOf = (source) => {
      const resolved = source.startsWith('.') ? path.resolve(path.dirname(filename), source).replace(/\\/g, '/') : source;
      const service = resolved.match(CHECKED_SERVICES)?.[1];
      if (service) return { name: service, value: authorizationServices()[service] };
      const model = resolved.match(MODEL_PATH)?.[1];
      const models = mongooseModels();
      return model && models[model] ? { name: model, value: models[model] } : null;
    };
    const bound = new Map(); // declarator -> { name, value }
    const declaratorOf = (identifier) => {
      for (let scope = context.sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const variable = scope.set.get(identifier.name);
        if (variable) return variable.defs.length === 1 ? variable.defs[0].node : null;
      }
      return null;
    };
    return {
      VariableDeclarator(node) {
        const source = node.id.type === 'Identifier' ? requireSource(node.init) : null;
        const target = source === null ? null : moduleOf(source);
        if (target) bound.set(node, target);
      },
      MemberExpression(node) {
        if (node.computed || node.object.type !== 'Identifier' || isWrite(node)) return;
        const target = bound.get(declaratorOf(node.object));
        const name = node.property.name;
        if (target && !(name in target.value)) {
          context.report({ node: node.property, messageId: 'missing', data: { module: target.name, name } });
        }
      },
    };
  },
};

// The admin panel checked an invitation with
// GET /api/auth/check-verification-token/:token, and app.js logged every
// request's req.path, so each invitation token landed in logs/app.log and whoever
// read it set the invitee's password. A URL ends up in logs, browser history and
// proxies: a secret goes in the request body. And a log line names the route
// (routeOf(req), utils/requestRoute.js), never the URL.
const SECRET_NAME = /token|secret|password/i;
const URL_PARTS = new Set(['path', 'url', 'originalUrl']);
const LOG_METHODS = new Set(['log', 'info', 'warn', 'error', 'debug', 'verbose', 'security', 'audit']);
const isRequest = (node) => node?.type === 'Identifier' && /^req(uest)?$/.test(node.name);

// logger.warn(...), logger[level](...), console.log(...), this.log(...) in loggerService.
const isLogCall = (node) => {
  if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return false;
  const { object } = node.callee;
  if (object.type === 'Identifier' && ['logger', 'console'].includes(object.name)) return true;
  return object.type === 'ThisExpression' && LOG_METHODS.has(propertyName(node.callee));
};

const secretNotInUrl = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/owasp-auth)', 'A secret travels in the request body, never in the URL path or query.'),
    messages: {
      path: "':{{param}}' puts a secret in the URL, and URLs are logged. Take it from the body: router.post('{{base}}', ...) with req.body.{{param}}.",
      query: "req.query.{{param}} puts a secret in the URL, and URLs are logged. Take it from the body.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type !== 'MemberExpression' || !ROUTE_METHODS.has(calleeName(node))) return;
        const routePath = stringValue(node.arguments[0]);
        if (!routePath) return;
        for (const [, param] of routePath.matchAll(/:(\w+)/g)) {
          if (!SECRET_NAME.test(param)) continue;
          const base = routePath.slice(0, routePath.indexOf(`:${param}`)).replace(/\/$/, '');
          context.report({ node: node.arguments[0], messageId: 'path', data: { param, base } });
        }
      },
      MemberExpression(node) {
        const param = propertyName(node);
        if (typeof param !== 'string' || !SECRET_NAME.test(param)) return;
        if (node.object.type === 'MemberExpression' && propertyName(node.object) === 'query' && isRequest(node.object.object)) {
          context.report({ node, messageId: 'query', data: { param } });
        }
      },
    };
  },
};

const logRouteNotUrl = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/owasp-auth)', 'A log line names the route a request matched, never its URL.'),
    messages: {
      url: 'req.{{part}} is the URL as sent, and a URL can carry a secret (an invitation token did). Log routeOf(req) from utils/requestRoute.js.',
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        const part = propertyName(node);
        if (!URL_PARTS.has(part) || !isRequest(node.object)) return;
        if (context.sourceCode.getAncestors(node).some(isLogCall)) {
          context.report({ node, messageId: 'url', data: { part } });
        }
      },
    };
  },
};

// Sign-in, register and forgot-password ran express-validator's normalizeEmail(),
// which strips Gmail dots and +tags, while POST /api/users stored the address as
// typed: an admin created as first.last@gmail.com could never sign in. And the
// limiters keyed on the address as typed, so victim+1@, victim+2@ ... each mailed
// the same person past the reset limit. utils/email.js holds the one form.
const USER_QUERIES = new Set([
  'find', 'findOne', 'exists', 'countDocuments', 'findOneAndUpdate', 'findOneAndDelete',
  'updateOne', 'updateMany', 'deleteOne', 'deleteMany', 'where',
]);

const emailOneForm = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/owasp-auth)', 'An email is stored and looked up in one form, utils/email.js.'),
    messages: {
      normalize:
        'normalizeEmail() strips Gmail dots and +tags, so the account stored as typed is not found. Look the user up with emailLookup(email); key a rate limit with emailBucket(email) (utils/email.js).',
      lookup:
        'Find a user by email with { email: emailLookup(email) } (utils/email.js). It also finds rows stored in the old stripped form, so no second account is made for one mailbox.',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (calleeName(node) === 'normalizeEmail') {
          context.report({ node, messageId: 'normalize' });
          return;
        }
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || !USER_QUERIES.has(calleeName(node))) return;
        if (callee.object.type !== 'Identifier' || callee.object.name !== 'User') return;
        const filter = node.arguments[0];
        if (filter?.type !== 'ObjectExpression') return;
        for (const property of filter.properties) {
          if (property.type !== 'Property' || keyName(property.key) !== 'email') continue;
          const value = property.value;
          if (value.type === 'CallExpression' && calleeName(value) === 'emailLookup') continue;
          context.report({ node: property, messageId: 'lookup' });
        }
      },
    };
  },
};

// PUT /api/services/:id wrote with findByIdAndUpdate and no runValidators, and
// mongoose checks an update against the schema only when asked. A church admin
// stored a 9,000,000-character description (limit 2000), a 5,000-character name
// and an unknown service type, and the public services list grew from 1.8 KB to
// 9 MB.
const UPDATE_CALLS = new Set(['findByIdAndUpdate', 'findOneAndUpdate', 'updateOne', 'updateMany', 'replaceOne', 'findOneAndReplace']);

const runsValidators = (arg) =>
  arg?.type === 'ObjectExpression' &&
  arg.properties.some(
    (p) => p.type === 'Property' && !p.computed && (p.key.name ?? p.key.value) === 'runValidators' && p.value.value === true
  );

const updateRunsValidators = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/owasp-data)', 'An update call runs the schema validators.'),
    messages: {
      validators:
        "{{name}} skips the schema's validators unless asked, so lengths, enums and custom checks never run. Pass { runValidators: true } in its options.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const name = calleeName(node);
        if (node.callee.type !== 'MemberExpression' || !UPDATE_CALLS.has(name)) return;
        if (!node.arguments.some(runsValidators)) context.report({ node, messageId: 'validators', data: { name } });
      },
    };
  },
};

// A service's contactInfo.website was a bare String, so a team leader stored
// "javascript:fetch(...)" and the public site served it as a link. Every schema
// path that holds a link or an image address is declared with webUrl()
// (utils/webUrl.js), which takes http(s) only.
const URL_PATH = /(url|website|link|href|image|thumbnail)$/i;

const isStringPath = (value) =>
  (value.type === 'Identifier' && value.name === 'String') ||
  (value.type === 'ObjectExpression' &&
    value.properties.some(
      (p) => p.type === 'Property' && (p.key.name ?? p.key.value) === 'type' && p.value.type === 'Identifier' && p.value.name === 'String'
    ));

const webUrlPaths = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/owasp-data)', 'A schema path holding a link is declared with webUrl().'),
    messages: {
      plain:
        "'{{name}}' holds a link a page puts in an href or src, and a bare String takes javascript: too. Declare it with webUrl() from utils/webUrl.js, which takes http(s) only.",
    },
    schema: [],
  },
  create(context) {
    return {
      Property(node) {
        const name = node.computed ? null : (node.key.name ?? node.key.value);
        if (typeof name === 'string' && URL_PATH.test(name) && isStringPath(node.value)) {
          context.report({ node, messageId: 'plain', data: { name } });
        }
      },
    };
  },
};

// services/emailService.js built its HTML mails with plain template strings, so
// `Hello ${user.name},` put a church admin's own headings and links into a real
// ACS invitation. An HTML mail is built with the html tag (utils/html.js), which
// escapes every value; raw() takes only a fixed fragment of our own markup.
const isStaticString = (node) =>
  (node?.type === 'Literal' && typeof node.value === 'string') ||
  (node?.type === 'TemplateLiteral' && node.expressions.length === 0);

const htmlMailEscaped = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/owasp-data)', 'HTML mail is built with the html tag, which escapes every value.'),
    messages: {
      untagged:
        'This HTML puts values in as markup, so a name like "</p><a href=...>" becomes part of the mail. Build it with the html tag from utils/html.js, which escapes every value.',
      raw: 'raw() puts its argument in as markup. Give it a fixed string of our own markup; anything a person typed goes in through the html tag as text.',
    },
    schema: [],
  },
  create(context) {
    return {
      Property(node) {
        if (node.parent.type !== 'ObjectExpression' || node.computed || (node.key.name ?? node.key.value) !== 'html') return;
        // module.exports = { html } hands out the tag; it is not a mail.
        const holder = node.parent.parent;
        if (holder.type === 'AssignmentExpression' && context.sourceCode.getText(holder.left) === 'module.exports') return;
        const value = node.value;
        const tagged = value.type === 'TaggedTemplateExpression' && value.tag.type === 'Identifier' && value.tag.name === 'html';
        if (!tagged && !isStaticString(value)) context.report({ node: value, messageId: 'untagged' });
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'raw' && !isStaticString(node.arguments[0])) {
          context.report({ node, messageId: 'raw' });
        }
      },
    };
  },
};

// middleware/auditLog.js and routes/superAdmin.js wrote the first X-Forwarded-For
// value into AuditLog.ipAddress, so whoever made the request chose the address the
// audit trail shows. req.ip reads the header only as far as app.js trusts the proxy.
const CLIENT_IP_HEADER = /^x-(forwarded-for|real-ip)$/i;

const clientIpFromReqIp = {
  meta: {
    type: 'problem',
    docs: doc('pending (fix/owasp-data)', "Take the caller's address from req.ip, never a forwarding header."),
    messages: {
      header:
        "Anyone can send '{{name}}', so it names whatever address the caller likes. Use req.ip: Express reads the header only as far as app.js's 'trust proxy' allows.",
    },
    schema: [],
  },
  create(context) {
    const report = (node, name) => context.report({ node, messageId: 'header', data: { name } });
    return {
      // req.headers['x-forwarded-for']
      MemberExpression(node) {
        const name = node.computed ? stringValue(node.property) : null;
        if (name && CLIENT_IP_HEADER.test(name) && node.object.type === 'MemberExpression' && memberName(node.object) === 'headers') {
          report(node, name);
        }
      },
      // req.get('X-Forwarded-For'), req.header('x-real-ip')
      CallExpression(node) {
        const name = stringValue(node.arguments[0]);
        if (name && CLIENT_IP_HEADER.test(name) && ['get', 'header'].includes(calleeName(node))) report(node, name);
      },
    };
  },
};

export const plugin = {
  meta: { name: 'eslint-plugin-acs', version: '1.0.0' },
  rules: {
    'no-request-body-as-update': noRequestBodyAsUpdate,
    'password-policy-on-write': passwordPolicyOnWrite,
    'no-user-organizations': noUserOrganizations,
    'no-objectid-isvalid': noObjectIdIsValid,
    'authorize-before-user-permissions': authorizeBeforeUserPermissions,
    'error-handler-has-four-params': errorHandlerHasFourParams,
    'mongoose-paths': mongoosePaths,
    'super-admin-via-service': superAdminViaService,
    'auth-middleware-from-auth-js': authMiddlewareFromAuthJs,
    'org-assignments-via-service': orgAssignmentsViaService,
    'hierarchical-auth-reads-param': hierarchicalAuthReadsParam,
    'no-context-header': noContextHeader,
    'level-default-nullish': levelDefaultNullish,
    'no-user-permissions': noUserPermissions,
    'release-owned-images': releaseOwnedImages,
    'media-usable-by-caller': mediaUsableByCaller,
    'catalogue-write-not-branch-scoped': catalogueWriteNotBranchScoped,
    'team-row-needs-can-add-to-team': teamRowNeedsCanAddToTeam,
    'team-row-elem-match': teamRowElemMatch,
    'team-roles-one-list': teamRolesOneList,
    'member-exists': memberExists,
    'secret-not-in-url': secretNotInUrl,
    'log-route-not-url': logRouteNotUrl,
    'email-one-form': emailOneForm,
    'update-runs-validators': updateRunsValidators,
    'web-url-paths': webUrlPaths,
    'html-mail-escaped': htmlMailEscaped,
    'client-ip-from-req-ip': clientIpFromReqIp,
  },
};

export const ruleConfig = Object.fromEntries(Object.keys(plugin.rules).map((name) => [`acs/${name}`, 'error']));
