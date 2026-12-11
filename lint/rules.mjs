// The "acs" ESLint plugin: one rule per bug we shipped and fixed. Register: lint/BUG-RULES.md.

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

export const plugin = {
  meta: { name: 'eslint-plugin-acs', version: '1.0.0' },
  rules: {
    'no-user-organizations': noUserOrganizations,
    'no-objectid-isvalid': noObjectIdIsValid,
    'authorize-before-user-permissions': authorizeBeforeUserPermissions,
    'error-handler-has-four-params': errorHandlerHasFourParams,
  },
};

export const ruleConfig = Object.fromEntries(Object.keys(plugin.rules).map((name) => [`acs/${name}`, 'error']));
