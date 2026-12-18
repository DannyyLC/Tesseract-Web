import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { DatasetField, DatasetRecordDto } from '@tesseract/types';
import { RecordsGrid } from './records-grid';

jest.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

const LONG_TEXT =
  'Descripción muy larga que no cabe en la celda y que antes solo se podía leer en el tooltip';

const fields: DatasetField[] = [
  { key: 'nombre', label: 'Nombre', type: 'text', order: 0 },
  { key: 'descripcion', label: 'Descripción', type: 'text', order: 1 },
  { key: 'precio', label: 'Precio', type: 'number', order: 2 },
];

const records = [
  { id: 'r1', data: { nombre: 'Uno', descripcion: LONG_TEXT, precio: 10 } },
  { id: 'r2', data: { nombre: 'Dos', descripcion: 'Corta', precio: 20 } },
] as unknown as DatasetRecordDto[];

function renderGrid(props: Partial<React.ComponentProps<typeof RecordsGrid>> = {}) {
  const onUpdate = jest.fn().mockResolvedValue(undefined);
  const onCreate = jest.fn().mockResolvedValue(undefined);
  render(
    <RecordsGrid
      fields={fields}
      records={records}
      onCreate={onCreate}
      onUpdate={onUpdate}
      {...props}
    />,
  );
  return { onUpdate, onCreate };
}

const expandButtons = () => screen.getAllByRole('button', { name: 'expandRow' });
const panels = () => screen.queryAllByRole('definition').length;

describe('RecordsGrid — fila expandible', () => {
  it('abre el panel con el valor completo y lo vuelve a cerrar', async () => {
    const user = userEvent.setup();
    renderGrid();

    expect(panels()).toBe(0);
    await user.click(expandButtons()[0]);

    // Una columna por renglón: el texto largo aparece completo, no recortado.
    expect(panels()).toBe(fields.length);
    expect(screen.getAllByText(LONG_TEXT)).toHaveLength(2); // celda recortada + panel

    await user.click(screen.getByRole('button', { name: 'collapseRow' }));
    expect(panels()).toBe(0);
  });

  it('solo deja una fila abierta a la vez', async () => {
    const user = userEvent.setup();
    renderGrid();

    await user.click(expandButtons()[0]);
    await user.click(expandButtons()[0]); // tras abrir la primera, el único "expandRow" es de r2

    expect(screen.getAllByRole('button', { name: 'collapseRow' })).toHaveLength(1);
    expect(panels()).toBe(fields.length);
    expect(screen.getAllByText('Corta')).toHaveLength(2);
    expect(screen.getAllByText(LONG_TEXT)).toHaveLength(1); // r1 ya cerró
  });

  it('funciona también en solo lectura', async () => {
    const user = userEvent.setup();
    renderGrid({ readOnly: true });

    await user.click(expandButtons()[0]);
    expect(panels()).toBe(fields.length);
    expect(screen.queryByRole('button', { name: 'edit' })).not.toBeInTheDocument();
  });

  it('al editar abre el panel con textarea para el texto y guarda el borrador', async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderGrid();

    await user.click(screen.getAllByRole('button', { name: 'edit' })[0]);

    const descripcion = screen.getByRole('textbox', { name: 'Descripción' });
    expect(descripcion.tagName).toBe('TEXTAREA');
    expect(screen.getByRole('spinbutton', { name: 'Precio' })).toHaveValue(10);

    // Mientras se edita, ninguna fila se puede abrir ni cerrar.
    expect(screen.getByRole('button', { name: 'collapseRow' })).toBeDisabled();
    expandButtons().forEach((button) => expect(button).toBeDisabled());

    await user.clear(descripcion);
    await user.type(descripcion, 'Nuevo texto');

    // Una sola forma de guardar y de cancelar: al pie del panel, no repetidas en la fila.
    expect(screen.getAllByRole('button', { name: 'save' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'cancel' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'save' }));

    expect(onUpdate).toHaveBeenCalledWith('r1', {
      nombre: 'Uno',
      descripcion: 'Nuevo texto',
      precio: '10',
    });
  });

  it('agregar fila captura en el panel', async () => {
    const user = userEvent.setup();
    const { onCreate } = renderGrid();

    await user.click(screen.getByRole('button', { name: /addRow/ }));
    const row = screen.getByRole('textbox', { name: 'Nombre' }).closest('td') as HTMLElement;

    await user.type(within(row).getByRole('textbox', { name: 'Nombre' }), 'Tres');
    await user.click(within(row).getByRole('button', { name: 'save' }));

    expect(onCreate).toHaveBeenCalledWith({ nombre: 'Tres', descripcion: '', precio: '' });
  });
});

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

describe('RecordsGrid — imagen en el formulario de la fila', () => {
  const imageFields: DatasetField[] = [
    { key: 'nombre', label: 'Nombre', type: 'text', order: 0 },
    { key: 'foto', label: 'Foto', type: 'image', order: 1 },
  ];
  const photo = new File(['x'], 'foto.jpg', { type: 'image/jpeg' });

  beforeAll(() => {
    // jsdom no implementa las URL de blob que usa la vista previa.
    URL.createObjectURL = jest.fn(() => 'blob:preview');
    URL.revokeObjectURL = jest.fn();
  });

  function renderWithMedia(setImage: jest.Mock) {
    const media = {
      imageUrl: jest.fn(() => 'http://api/img'),
      setImage,
      removeImage: jest.fn().mockResolvedValue(undefined),
    };
    const onCreate = jest.fn().mockResolvedValue({ id: 'nuevo', data: {} });
    const onImagesChanged = jest.fn();
    render(
      <RecordsGrid
        fields={imageFields}
        records={[]}
        onCreate={onCreate}
        onUpdate={jest.fn()}
        media={media as never}
        onImagesChanged={onImagesChanged}
      />,
    );
    return { media, onCreate, onImagesChanged };
  }

  const pickPhoto = async (user: ReturnType<typeof userEvent.setup>) => {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, photo);
  };

  const writeDescription = (user: ReturnType<typeof userEvent.setup>, text: string) =>
    user.type(screen.getByRole('textbox', { name: 'imageDescriptionLabel' }), text);

  it('sin descripción no se guarda ni la fila ni la foto, y se dice en el campo', async () => {
    const user = userEvent.setup();
    const setImage = jest.fn();
    const { onCreate } = renderWithMedia(setImage);

    await user.click(screen.getByRole('button', { name: /addRow/ }));
    // Sin foto no hay nada que describir.
    expect(
      screen.queryByRole('textbox', { name: 'imageDescriptionLabel' }),
    ).not.toBeInTheDocument();

    await pickPhoto(user);
    await user.click(screen.getByRole('button', { name: 'save' }));

    expect(onCreate).not.toHaveBeenCalled();
    expect(setImage).not.toHaveBeenCalled();
    expect(screen.getByText('imageDescriptionRequired')).toBeInTheDocument();
  });

  it('al crear la fila deja elegir la foto y la sube con el id de la fila nueva', async () => {
    const user = userEvent.setup();
    const setImage = jest.fn().mockResolvedValue(undefined);
    const { onCreate, onImagesChanged } = renderWithMedia(setImage);

    await user.click(screen.getByRole('button', { name: /addRow/ }));
    await pickPhoto(user);
    await writeDescription(user, '  Pickup blanca ');

    // Elegirla no sube nada: espera a «Guardar», como los demás campos.
    expect(setImage).not.toHaveBeenCalled();
    expect(screen.getByText('imagePendingHint')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'save' }));

    expect(onCreate).toHaveBeenCalled();
    expect(setImage).toHaveBeenCalledWith('nuevo', 'foto', photo, 'Pickup blanca');
    expect(onImagesChanged).toHaveBeenCalled();
  });

  it('si la foto falla, la fila ya quedó creada y se dice así', async () => {
    const user = userEvent.setup();
    const setImage = jest.fn().mockRejectedValue(new Error('red'));
    const { onCreate } = renderWithMedia(setImage);

    await user.click(screen.getByRole('button', { name: /addRow/ }));
    await pickPhoto(user);
    await writeDescription(user, 'Pickup blanca');
    await user.click(screen.getByRole('button', { name: 'save' }));

    expect(onCreate).toHaveBeenCalled();
    expect(screen.getByText('imageFailedAfterSave')).toBeInTheDocument();
  });

  it('cancelar descarta la foto elegida sin subirla', async () => {
    const user = userEvent.setup();
    const setImage = jest.fn();
    renderWithMedia(setImage);

    await user.click(screen.getByRole('button', { name: /addRow/ }));
    await pickPhoto(user);
    await user.click(screen.getByRole('button', { name: 'cancel' }));

    expect(setImage).not.toHaveBeenCalled();
  });

  describe('con una imagen ya guardada', () => {
    function renderRow(data: Record<string, string | null>) {
      const onUpdate = jest.fn().mockResolvedValue(undefined);
      const media = {
        imageUrl: jest.fn(() => 'http://api/img'),
        setImage: jest.fn().mockResolvedValue(undefined),
        removeImage: jest.fn().mockResolvedValue(undefined),
      };
      render(
        <RecordsGrid
          fields={imageFields}
          records={[{ id: 'r1', data }] as unknown as DatasetRecordDto[]}
          onCreate={jest.fn()}
          onUpdate={onUpdate}
          media={media as never}
        />,
      );
      return { onUpdate, media };
    }
    const description = () => screen.getByRole('textbox', { name: 'imageDescriptionLabel' });

    it('corrige la descripción sin volver a subir la foto', async () => {
      const user = userEvent.setup();
      const { onUpdate, media } = renderRow({ nombre: 'Hilux', foto: 'img', _desc_foto: 'Pickup' });

      await user.click(screen.getByRole('button', { name: 'edit' }));
      expect(description()).toHaveValue('Pickup');
      await user.type(description(), ' blanca');
      await user.click(screen.getByRole('button', { name: 'save' }));

      expect(onUpdate).toHaveBeenCalledWith('r1', {
        nombre: 'Hilux',
        _desc_foto: 'Pickup blanca',
      });
      expect(media.setImage).not.toHaveBeenCalled();
    });

    it('al cambiar la foto la descripción se vacía y hay que escribir otra', async () => {
      const user = userEvent.setup();
      const { onUpdate, media } = renderRow({ nombre: 'Hilux', foto: 'img', _desc_foto: 'Pickup' });

      await user.click(screen.getByRole('button', { name: 'edit' }));
      await pickPhoto(user);
      expect(description()).toHaveValue('');

      await user.click(screen.getByRole('button', { name: 'save' }));
      expect(onUpdate).not.toHaveBeenCalled();

      await user.type(description(), 'De noche');
      await user.click(screen.getByRole('button', { name: 'save' }));
      expect(media.setImage).toHaveBeenCalledWith('r1', 'foto', photo, 'De noche');
      // La descripción nueva viaja con la foto, no con la fila: no debe describir a la anterior.
      expect(onUpdate).toHaveBeenCalledWith('r1', { nombre: 'Hilux' });
    });

    it('deshacer el cambio de foto recupera su descripción', async () => {
      const user = userEvent.setup();
      renderRow({ nombre: 'Hilux', foto: 'img', _desc_foto: 'Pickup' });

      await user.click(screen.getByRole('button', { name: 'edit' }));
      await pickPhoto(user);
      await user.click(screen.getByRole('button', { name: 'imageUndo' }));
      expect(description()).toHaveValue('Pickup');
    });

    it('una imagen vieja sin descripción se avisa, pero deja editar el resto de la fila', async () => {
      const user = userEvent.setup();
      const { onUpdate } = renderRow({ nombre: 'Hilux', foto: 'img' });
      expect(screen.getByLabelText('imageDescriptionMissing')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'edit' }));
      await user.click(screen.getByRole('button', { name: 'save' }));
      expect(onUpdate).toHaveBeenCalledWith('r1', { nombre: 'Hilux' });
    });

    it('quita la imagen sin pedir descripción', async () => {
      const user = userEvent.setup();
      const { media } = renderRow({ nombre: 'Hilux', foto: 'img', _desc_foto: 'Pickup' });

      await user.click(screen.getByRole('button', { name: 'edit' }));
      await user.click(screen.getByRole('button', { name: 'imageRemove' }));
      await user.click(screen.getByRole('button', { name: 'save' }));
      expect(media.removeImage).toHaveBeenCalledWith('r1', 'foto');
    });
  });
});
