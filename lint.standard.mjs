// Estándar de calidad compartido: lo copia quality/sync.sh y no se edita en el repo. Son las reglas
// que bun lint no trae; la configuración está en el bunfig.toml del paquete.
import { builtinModules } from "node:module";

const FUNCTION_NODE_TYPES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const MODULE_LEVEL_PARENTS = new Set(["Program", "ExportNamedDeclaration"]);

function isModuleConstantInitializer(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (FUNCTION_NODE_TYPES.has(current.type)) return false;
    if (current.type === "VariableDeclarator") {
      const declaration = current.parent;
      return declaration.kind === "const" && MODULE_LEVEL_PARENTS.has(declaration.parent.type);
    }
  }
  return false;
}

const RADIX_FUNCTIONS = new Set(["parseInt", "Number.parseInt"]);
const NAMING_PARENTS = new Set([
  "ObjectExpression",
  "Property",
  "VariableDeclarator",
  "AssignmentPattern",
  "TSEnumMember",
  "TSLiteralType",
]);

function isRadix(node, sourceCode) {
  const { parent } = node;
  return (
    parent.type === "CallExpression" &&
    parent.arguments[1] === node &&
    RADIX_FUNCTIONS.has(sourceCode.getText(parent.callee))
  );
}

function isIndex(node) {
  return node.parent.type === "MemberExpression" && node.parent.property === node;
}

function isNamedByParent(node) {
  const { parent } = node;
  if (NAMING_PARENTS.has(parent.type) || parent.type.startsWith("JSX")) return true;
  if (parent.type === "AssignmentExpression") return parent.left.type !== "Identifier";
  return parent.type === "PropertyDefinition" && parent.readonly === true;
}

// El número que inicializa una constante de módulo ya tiene nombre (el de la constante o el del campo
// del esquema). Dentro de una función sigue prohibido.
const noMagicNumbers = {
  meta: {
    type: "suggestion",
    schema: [{ type: "object", properties: { ignore: { type: "array" } }, additionalProperties: false }],
    messages: { magic: "Número mágico {{raw}}: ponele nombre con una constante." },
  },
  create(context) {
    const allowed = new Set(context.options[0]?.ignore);
    return {
      Literal(literal) {
        if (typeof literal.value !== "number") return;
        const negative = literal.parent.type === "UnaryExpression" && literal.parent.operator === "-";
        const node = negative ? literal.parent : literal;
        if (allowed.has(negative ? -literal.value : literal.value)) return;
        if (isIndex(node) || isRadix(node, context.sourceCode) || isNamedByParent(node)) return;
        if (isModuleConstantInitializer(node)) return;
        context.report({ node, messageId: "magic", data: { raw: context.sourceCode.getText(node) } });
      },
    };
  },
};

const NESTING_STRUCTURES = new Set([
  "ConditionalExpression",
  "SwitchStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "CatchClause",
]);
const JUMPS = new Set(["BreakStatement", "ContinueStatement"]);
const CONDITION_OPERATORS = new Set(["&&", "||"]);
const JSX_CONTAINER = "JSXExpressionContainer";

function childrenOf(node, visitorKeys) {
  return (visitorKeys[node.type] ?? []).flatMap((key) => node[key] ?? []).filter(Boolean);
}

function startsOperatorSequence(node) {
  return (
    node.type === "LogicalExpression" &&
    CONDITION_OPERATORS.has(node.operator) &&
    node.parent.type !== JSX_CONTAINER &&
    !(node.parent.type === "LogicalExpression" && node.parent.operator === node.operator)
  );
}

// La complejidad cognitiva de Sonar: cada salto del flujo suma uno, más lo anidado que esté. Una
// función adentro de otra se mide por separado.
function measureCognitiveComplexity(root, visitorKeys) {
  let total = 0;
  const visitIf = (node, nesting, isElseIf) => {
    total += isElseIf ? 1 : 1 + nesting;
    visit(node.test, nesting);
    visit(node.consequent, nesting + 1);
    if (node.alternate?.type === "IfStatement") visitIf(node.alternate, nesting, true);
    else if (node.alternate) {
      total += 1;
      visit(node.alternate, nesting + 1);
    }
  };
  const visit = (node, nesting) => {
    if (FUNCTION_NODE_TYPES.has(node.type)) return;
    if (node.type === "IfStatement") {
      visitIf(node, nesting, false);
      return;
    }
    const nests = NESTING_STRUCTURES.has(node.type);
    if (nests) total += 1 + nesting;
    if (startsOperatorSequence(node) || (JUMPS.has(node.type) && node.label)) total += 1;
    for (const child of childrenOf(node, visitorKeys)) visit(child, nests ? nesting + 1 : nesting);
  };
  visit(root.body, 0);
  return total;
}

const cognitiveComplexity = {
  meta: {
    type: "suggestion",
    schema: [{ type: "integer", minimum: 0 }],
    messages: { complex: "Complejidad cognitiva {{total}} (máximo {{limit}}): partí la función." },
  },
  create(context) {
    const [limit] = context.options;
    const check = (node) => {
      const total = measureCognitiveComplexity(node, context.sourceCode.visitorKeys);
      if (total > limit) context.report({ node, messageId: "complex", data: { total, limit } });
    };
    return Object.fromEntries([...FUNCTION_NODE_TYPES].map((type) => [type, check]));
  },
};

const HTML_PROPERTIES = new Set(["innerHTML", "outerHTML", "srcdoc"]);
const HTML_ARGUMENT = Object.freeze({
  insertAdjacentHTML: 1,
  createContextualFragment: 0,
  setHTMLUnsafe: 0,
  write: 0,
  writeln: 0,
});
const DOCUMENT_METHODS = new Set(["write", "writeln"]);

function isFixedText(node) {
  return node.type === "Literal" || (node.type === "TemplateLiteral" && node.expressions.length === 0);
}

const noUnsafeHtml = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      unsafe: "HTML armado en ejecución: usá textContent o nodos, que no ejecutan lo que traiga el dato.",
    },
  },
  create(context) {
    const report = (node, html) => {
      if (html !== undefined && !isFixedText(html)) context.report({ node, messageId: "unsafe" });
    };
    return {
      AssignmentExpression(node) {
        if (node.left.type === "MemberExpression" && HTML_PROPERTIES.has(node.left.property.name)) {
          report(node, node.right);
        }
      },
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression") return;
        const method = node.callee.property.name;
        if (!Object.hasOwn(HTML_ARGUMENT, method)) return;
        if (DOCUMENT_METHODS.has(method) && node.callee.object.name !== "document") return;
        report(node, node.arguments[HTML_ARGUMENT[method]]);
      },
    };
  },
};

// Un módulo que lee cookies o headers, usa un módulo de Node o lee una variable de entorno privada
// sólo puede correr en el servidor: importa "server-only", y el build de Next frena al componente
// cliente que lo alcance en vez de mandar el secreto al navegador o romper en él. Un "use server"
// queda afuera: el cliente lo importa a propósito, como referencia a la acción.
const SERVER_ONLY_MODULE = "server-only";
const REQUEST_SCOPED_MODULE = "next/headers";
const PUBLIC_ENVIRONMENT_PREFIX = "NEXT_PUBLIC_";
const INLINED_ENVIRONMENT_VARIABLES = new Set(["NODE_ENV"]);
const NODE_MODULES = new Set(builtinModules);

function isNodeModule(source) {
  return source.startsWith("node:") || NODE_MODULES.has(source) || NODE_MODULES.has(source.split("/")[0]);
}

function isPrivateEnvironmentVariable(name) {
  return !name.startsWith(PUBLIC_ENVIRONMENT_PREFIX) && !INLINED_ENVIRONMENT_VARIABLES.has(name);
}

function isProcessEnvironment(node) {
  return (
    node.type === "MemberExpression" &&
    node.object.type === "Identifier" &&
    node.object.name === "process" &&
    node.property.type === "Identifier" &&
    node.property.name === "env"
  );
}

function environmentVariableName(member) {
  if (!member.computed && member.property.type === "Identifier") return member.property.name;
  if (member.property.type === "Literal" && typeof member.property.value === "string")
    return member.property.value;
  return undefined;
}

function hasDirective(program, directive) {
  return program.body.some((statement) => statement.directive === directive);
}

const serverOnlyMarker = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      missing: 'Este módulo {{why}}: sólo corre en el servidor y tiene que importar "server-only".',
    },
  },
  create(context) {
    let marked = false;
    let firstReason;
    const remember = (node, why) => {
      firstReason ??= { node, why };
    };
    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (source === SERVER_ONLY_MODULE) marked = true;
        if (node.importKind === "type") return;
        if (source === REQUEST_SCOPED_MODULE) remember(node, "lee cookies o headers del pedido");
        else if (isNodeModule(source)) remember(node, `usa el módulo de Node «${source}»`);
      },
      MemberExpression(node) {
        if (!isProcessEnvironment(node.object)) return;
        const name = environmentVariableName(node);
        if (name === undefined || isPrivateEnvironmentVariable(name)) {
          remember(node, `lee la variable de entorno privada ${name ?? "process.env[…]"}`);
        }
      },
      VariableDeclarator(node) {
        if (node.init !== null && isProcessEnvironment(node.init)) {
          remember(node, "lee las variables de entorno privadas");
        }
      },
      "Program:exit"(program) {
        if (marked || firstReason === undefined || hasDirective(program, "use server")) return;
        context.report({ node: firstReason.node, messageId: "missing", data: { why: firstReason.why } });
      },
    };
  },
};

export default {
  meta: { name: "standard" },
  rules: {
    "cognitive-complexity": cognitiveComplexity,
    "no-magic-numbers": noMagicNumbers,
    "no-unsafe-html": noUnsafeHtml,
    "server-only": serverOnlyMarker,
  },
};
