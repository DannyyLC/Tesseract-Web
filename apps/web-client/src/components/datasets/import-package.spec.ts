import { ImportPackageError, openImportPackage, packageFileInfo } from './import-package';

// jsdom no implementa `Blob.text()`; los navegadores sí.
if (!Blob.prototype.text) {
  Blob.prototype.text = function text(this: Blob) {
    return new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(this);
    });
  };
}

/** Un archivo como los entrega el selector de carpetas: con su ruta relativa. */
const inFolder = (path: string, content = 'x') => {
  const file = new File([content], path.slice(path.lastIndexOf('/') + 1));
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
};

const CSV = 'nombre,foto\nHilux,hilux.jpg\n';

describe('openImportPackage', () => {
  it('un CSV solo no trae imágenes', async () => {
    const pkg = await openImportPackage([new File([CSV], 'autos.csv')]);

    expect(pkg.csvName).toBe('autos.csv');
    expect(pkg.csv).toBe(CSV);
    expect(pkg.images.size).toBe(0);
  });

  it('de una carpeta toma el CSV y solo las imágenes de imagenes/, por nombre en minúsculas', async () => {
    const pkg = await openImportPackage([
      inFolder('Export/datos.csv', CSV),
      inFolder('Export/imagenes/Hilux.JPG', 'abc'),
      inFolder('Export/otra/hilux.jpg'),
      inFolder('Export/imagenes/sub/foto.jpg'),
      inFolder('Export/hilux.jpg'),
    ]);

    expect(pkg.csvName).toBe('datos.csv');
    expect([...pkg.images.keys()]).toEqual(['hilux.jpg']);
    expect(packageFileInfo(pkg)).toEqual([{ name: 'hilux.jpg', size: 3 }]);
    const image = pkg.images.get('hilux.jpg');
    await expect((await image?.read())?.text()).resolves.toBe('abc');
  });

  it('ignora lo que agrega el sistema operativo', async () => {
    const pkg = await openImportPackage([
      inFolder('Export/datos.csv', CSV),
      inFolder('Export/.DS_Store'),
      inFolder('Export/__MACOSX/datos.csv'),
      inFolder('Export/imagenes/._hilux.jpg'),
      inFolder('Export/imagenes/hilux.jpg'),
    ]);

    expect(pkg.images.size).toBe(1);
  });

  it('con varios CSV prefiere datos.csv, y el más cercano a la raíz', async () => {
    const pkg = await openImportPackage([
      inFolder('Export/notas.csv', 'a,b\n1,2\n'),
      inFolder('Export/viejo/datos.csv', 'viejo\n1\n'),
      inFolder('Export/datos.csv', CSV),
    ]);

    expect(pkg.csv).toBe(CSV);
  });

  it('no adivina entre dos CSV sin datos.csv', async () => {
    await expect(
      openImportPackage([inFolder('Export/a.csv'), inFolder('Export/b.csv')]),
    ).rejects.toMatchObject({ problem: { kind: 'manyCsv', names: ['a.csv', 'b.csv'] } });
  });

  it('una carpeta sin CSV o un archivo de otro tipo se explican', async () => {
    await expect(openImportPackage([inFolder('Export/imagenes/a.jpg')])).rejects.toBeInstanceOf(
      ImportPackageError,
    );
    await expect(openImportPackage([new File(['x'], 'autos.xlsx')])).rejects.toMatchObject({
      problem: { kind: 'unsupported', fileName: 'autos.xlsx' },
    });
  });
});
