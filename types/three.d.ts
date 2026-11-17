declare module "three" {
  export class Vector3 {
    x: number
    y: number
    z: number
    constructor(x?: number, y?: number, z?: number)
    set(x: number, y: number, z: number): this
  }
  export class Euler {
    x: number
    y: number
    z: number
  }
  export class Color {
    r: number
    g: number
    b: number
    constructor(color?: string | number)
  }
  export class Object3D {
    rotation: Euler
    scale: Vector3
    position: Vector3
    children: Object3D[]
    [key: string]: any
  }
  export class Group extends Object3D {}
  export class BufferAttribute {
    array: ArrayLike<number>
    itemSize: number
    count: number
    needsUpdate: boolean
    constructor(array: ArrayLike<number>, itemSize: number, normalized?: boolean)
  }
  export class BufferGeometry {
    attributes: Record<string, BufferAttribute>
    constructor(...args: any[])
    [key: string]: any
  }
  export class TubeGeometry extends BufferGeometry {}
  export class CylinderGeometry extends BufferGeometry {}
  export class IcosahedronGeometry extends BufferGeometry {}
  export class TorusGeometry extends BufferGeometry {}
  export class PlaneGeometry extends BufferGeometry {}
  export class SphereGeometry extends BufferGeometry {}
  export class BoxGeometry extends BufferGeometry {}
  export class RingGeometry extends BufferGeometry {}
  export class Material {
    constructor(parameters?: Record<string, any>)
    [key: string]: any
  }
  export class MeshStandardMaterial extends Material {}
  export class MeshBasicMaterial extends Material {}
  export class MeshPhysicalMaterial extends Material {}
  export class PointsMaterial extends Material {}
  export class LineBasicMaterial extends Material {}
  export class ShaderMaterial extends Material {
    uniforms: Record<string, { value: any }>
  }
  export class Light extends Object3D {
    intensity: number
    color: Color | string | number
    constructor(...args: any[])
  }
  export class AmbientLight extends Light {}
  export class PointLight extends Light {}
  export class SpotLight extends Light {}
  export class DirectionalLight extends Light {}
  export class Mesh extends Object3D {
    geometry: BufferGeometry
    material: Material | Material[]
  }
  export class Points extends Object3D {
    geometry: BufferGeometry
    material: Material | Material[]
  }
  export class CatmullRomCurve3 {
    constructor(points?: Vector3[], closed?: boolean, curveType?: string, tension?: number)
  }
  export const AdditiveBlending: any
  export const DoubleSide: any
  const THREE: Record<string, any>
  export default THREE
}
