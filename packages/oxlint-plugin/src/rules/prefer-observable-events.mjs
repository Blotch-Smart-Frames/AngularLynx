/**
 * Reports a public method of an Angular class (`@Injectable`, `@Service`,
 * `@Directive` or `@Component`) that's named like a subscription (`on`,
 * `listen`, `subscribe`, `watch*`, `add*Listener`, `add*Handler`) and takes a
 * function, such as `on(name, callback)`.
 *
 * Rationale: in Angular an event stream is an `Observable` (or a directive's
 * `output()`), ended with `unsubscribe()` or `takeUntilDestroyed()`, as
 * `Router.events` and this repo's `LynxBackButton.presses` are. A method that
 * takes a callback leaves the caller to stop it some other way, or not at
 * all: `LynxNativeModule.on()` could only be stopped by handing the callback
 * to `release()` (issue #1491). CodeRabbit's review asks the same, but it's
 * often rate limited, and #1483 added `release()` without its review.
 *
 * Skipped:
 *
 * - A member marked `@deprecated`, such as `LynxBackButton.on()`, which has
 *   its `Observable` already.
 * - Private members (`#on`, `private on`) and protected ones, which aren't
 *   the class's API.
 * - Type and interface declarations, such as the ones describing Lynx's
 *   `GlobalEventEmitter` or the web's `addEventListener()`: they describe an
 *   outside contract, and aren't class members.
 *
 * A real exception, a method that copies an outside contract, takes a disable
 * comment saying which.
 *
 * "Takes a function" is read from the parameters' types as written: a
 * function type, `Function`, a union with one of those, or a type alias in
 * the same file for one. A parameter typed through an import isn't seen.
 */

/** The decorators that make a class something an app injects or renders. */
const ANGULAR_DECORATORS = new Set([
  'Injectable',
  'Service',
  'Directive',
  'Component',
]);

/** The names that say a method subscribes its argument to something. */
const SUBSCRIPTION_NAME =
  /^(?:on|listen|subscribe|watch(?:[A-Z]\w*)?|add(?:[A-Z]\w*)?(?:Listener|Handler))$/;

/**
 * The decorator's name: `Injectable` for `@Injectable()` or `@ng.Injectable()`.
 */
const decoratorName = (decorator) => {
  let expression = decorator.expression;
  if (expression.type === 'CallExpression') expression = expression.callee;
  if (expression.type === 'Identifier') return expression.name;
  if (expression.type === 'MemberExpression' && !expression.computed) {
    return expression.property.name;
  }
  return undefined;
};

/**
 * The member's name, or undefined for a computed or private one.
 */
const memberName = (member) => {
  if (member.computed) return undefined;
  if (member.key.type === 'Identifier') return member.key.name;
  if (member.key.type === 'Literal' && typeof member.key.value === 'string') {
    return member.key.value;
  }
  return undefined;
};

/**
 * The parameters of a method, or of a property holding a function.
 */
const parametersOf = (member) => {
  if (member.type === 'MethodDefinition' && member.kind === 'method') {
    return member.value.params;
  }
  const value = member.type === 'PropertyDefinition' ? member.value : null;
  if (
    value?.type === 'ArrowFunctionExpression' ||
    value?.type === 'FunctionExpression'
  ) {
    return value.params;
  }
  return undefined;
};

/**
 * A parameter's type as written: `fn: T`, `fn?: T`, `fn: T = …`, `...fns: T`.
 */
const parameterType = (parameter) => {
  if (parameter.type === 'AssignmentPattern') {
    return parameterType(parameter.left);
  }
  return parameter.typeAnnotation?.typeAnnotation;
};

/**
 * Whether `type` is a function, following the same file's type aliases (by
 * name, in `aliases`) and unions.
 */
const isFunctionType = (type, aliases, seen = new Set()) => {
  if (!type) return false;
  switch (type.type) {
    case 'TSFunctionType':
      return true;
    case 'TSUnionType':
      return type.types.some((each) => isFunctionType(each, aliases, seen));
    case 'TSTypeReference': {
      if (type.typeName.type !== 'Identifier') return false;
      const name = type.typeName.name;
      if (name === 'Function') return true;
      // An alias that names itself, through a union, would loop.
      if (seen.has(name) || !aliases.has(name)) return false;
      seen.add(name);
      return isFunctionType(aliases.get(name), aliases, seen);
    }
    default:
      return false;
  }
};

export default {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        "Prefer an Observable to an Angular class's public method that subscribes a callback",
    },
    messages: {
      preferObservable:
        '`{{name}}()` takes a callback to listen with. Make the events an `Observable` (or an `output()`), ended with `unsubscribe()` or `takeUntilDestroyed()`, as Angular does, and mark `{{name}}()` `@deprecated` if it has to stay.',
    },
  },
  create(context) {
    /**
     * The file's module-level type aliases, by name, which a parameter's type
     * can name. One in a namespace or a function is left out: it could share
     * a name with another, and the rule reads names, not scopes.
     */
    const aliases = new Map();
    /** The Angular classes, checked once every alias is known. */
    const classes = [];

    const isDeprecated = (member) =>
      context.sourceCode.getCommentsBefore(member).some(
        // TSDoc only (`/** @deprecated */`): TypeScript and editors don't
        // read the tag in a plain block comment, so nothing warns the
        // caller. And only as a tag, at the start of a line, as TSDoc reads
        // one, not a mention of it in a sentence.
        (comment) =>
          comment.type === 'Block' &&
          comment.value.startsWith('*') &&
          /^\s*\*?\s*@deprecated\b/m.test(comment.value),
      );

    const check = (node) => {
      // Overloads are members of their own with one name: a name is reported
      // once, and not at all when any of them is deprecated. A static member
      // is another method than the instance one of the same name, so the two
      // are grouped apart.
      const byName = new Map();
      for (const member of node.body.body) {
        // A static block or an index signature has no name to call.
        if (!member.key || member.key.type === 'PrivateIdentifier') continue;
        if (
          member.accessibility === 'private' ||
          member.accessibility === 'protected'
        ) {
          continue;
        }
        const name = memberName(member);
        const parameters = parametersOf(member);
        if (!name || !parameters || !SUBSCRIPTION_NAME.test(name)) continue;
        const key = `${member.static ? 'static' : 'instance'} ${name}`;
        const entry = byName.get(key) ?? {
          name,
          members: [],
          callback: undefined,
        };
        entry.members.push(member);
        entry.callback ??= parameters.find((parameter) =>
          isFunctionType(parameterType(parameter), aliases),
        );
        byName.set(key, entry);
      }
      for (const { name, members, callback } of byName.values()) {
        if (!callback || members.some(isDeprecated)) continue;
        // On the callback rather than the name, so that a disable comment for
        // a real exception can sit on the line above it, inside the
        // signature, apart from the method's TSDoc.
        context.report({
          node: callback,
          messageId: 'preferObservable',
          data: { name },
        });
      }
    };

    const collect = (node) => {
      if (
        node.decorators?.some((d) => ANGULAR_DECORATORS.has(decoratorName(d)))
      ) {
        classes.push(node);
      }
    };

    return {
      TSTypeAliasDeclaration(node) {
        const declaration =
          node.parent.type === 'ExportNamedDeclaration' ? node.parent : node;
        if (declaration.parent.type !== 'Program') return;
        aliases.set(node.id.name, node.typeAnnotation);
      },
      ClassDeclaration: collect,
      ClassExpression: collect,
      'Program:exit'() {
        for (const node of classes) check(node);
      },
    };
  },
};
