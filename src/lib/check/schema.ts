import { dig } from '../json.ts'

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeOf(value) === 'object'
}

/**
 * Validate a value against the small JSON Schema subset the check schema uses: const, type, properties,
 * additionalProperties: false, required, items, minimum, maximum and minLength. Returns readable errors.
 */
export function validateSchema(schema: unknown, value: unknown, path = '$'): string[] {
  const errors: string[] = []
  const expectedConst = dig(schema, 'const')
  if (dig(schema, 'const') !== undefined && value !== expectedConst) {
    errors.push(`${path} must be ${JSON.stringify(expectedConst)}`)
    return errors
  }
  const type = dig(schema, 'type')
  if (typeof type === 'string' && typeOf(value) !== type) {
    errors.push(`${path} must be ${type}`)
    return errors
  }
  if (typeof value === 'number') {
    const minimum = dig(schema, 'minimum')
    const maximum = dig(schema, 'maximum')
    if (typeof minimum === 'number' && value < minimum) errors.push(`${path} must be at least ${String(minimum)}`)
    if (typeof maximum === 'number' && value > maximum) errors.push(`${path} must be at most ${String(maximum)}`)
  }
  if (typeof value === 'string') {
    const minLength = dig(schema, 'minLength')
    if (typeof minLength === 'number' && value.length < minLength) errors.push(`${path} must not be empty`)
  }
  if (Array.isArray(value)) {
    const items = dig(schema, 'items')
    if (items !== undefined)
      value.forEach((item, index) => errors.push(...validateSchema(items, item, `${path}[${String(index)}]`)))
  }
  if (isObject(value)) {
    const properties = dig(schema, 'properties')
    const known = isObject(properties) ? properties : {}
    const required = dig(schema, 'required')
    if (Array.isArray(required)) {
      for (const key of required)
        if (typeof key === 'string' && !(key in value)) errors.push(`${path}.${key} is required`)
    }
    for (const [key, child] of Object.entries(value)) {
      if (key in known) errors.push(...validateSchema(known[key], child, `${path}.${key}`))
      else if (dig(schema, 'additionalProperties') === false) errors.push(`${path}.${key} is not allowed`)
    }
  }
  return errors
}
