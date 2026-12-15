import { useState } from 'react'
import {
  IconCircleCheck,
  IconDotsVertical,
  IconFilter
} from '@tabler/icons-react'
import DropDownMenu, {
  DropDownMenuSeparator
} from 'app/_components/DropDownMenu/dropDownMenu'
import DropDownMenuItem from 'app/_components/DropDownMenuItem'
import MenuButton from 'app/_components/MenuButton'
import PageTitle from 'app/_components/PageTitle'
import { prepareGalleryFilters } from 'app/_db/galleryIndex'

const filters = [
  { value: 'all', label: 'Show all images', description: '' },
  { value: 'favorited', label: 'Show favorited', description: 'favorite' },
  {
    value: 'unfavorited',
    label: 'Show unfavorited',
    description: 'unfavorited'
  },
  { value: 'upscaled', label: 'Show upscaled', description: 'upscaled' }
] as const
const imageTypes = [
  { value: 'text2img', description: 'text2img' },
  { value: 'img2img', description: 'img2img' },
  { value: 'inpainting', description: 'inpainted' }
] as const
const options = [...filters, ...imageTypes]
type Filter = (typeof options)[number]['value']

export function describeFilter(filter: string, model: string) {
  if (filter === 'model') return `"${model}" `
  const description = options.find(({ value }) => value === filter)?.description
  return description ? description + ' ' : ''
}

type Menu = 'filter' | 'layout'
interface Props {
  selecting: boolean
  loading: boolean
  unfilteredCount?: number
  onToggleSelection: () => void
  onFilter: (filter: Filter) => void
  onLayout: (layout: 'grid' | 'layout') => void
  onSort: (sort: 'new' | 'old') => void
}

export default function GalleryToolbar({
  selecting,
  loading,
  unfilteredCount,
  onToggleSelection,
  onFilter,
  onLayout,
  onSort
}: Props) {
  const [menu, setMenu] = useState<Menu | null>(null)

  function toggle(next: Menu) {
    if (next === menu) return setMenu(null)
    if (next === 'filter' && unfilteredCount !== undefined)
      void prepareGalleryFilters(unfilteredCount)
    setMenu(next)
  }

  // Outside clicks close a menu after a delay. Don't close its replacement.
  function close(previous: Menu) {
    setMenu((current) => (current === previous ? null : current))
  }

  return (
    <div className="flex flex-row items-center w-full">
      <div className="inline-block w-1/2">
        <PageTitle>Your images</PageTitle>
      </div>
      <div className="flex flex-row justify-end w-1/2 items-start h-[38px] relative gap-2">
        <div inert={loading}>
          <MenuButton
            active={selecting}
            title="Select Images"
            onClick={() => {
              setMenu(null)
              onToggleSelection()
            }}
          >
            <IconCircleCheck size={24} />
          </MenuButton>
        </div>
        <div className="relative">
          <MenuButton
            active={menu === 'filter'}
            title="Filter images"
            onClick={() => toggle('filter')}
          >
            <IconFilter />
          </MenuButton>
          {menu === 'filter' && (
            <DropDownMenu handleClose={() => close('filter')}>
              {filters.map(({ value, label }) => (
                <DropDownMenuItem key={value} onClick={() => onFilter(value)}>
                  {label}
                </DropDownMenuItem>
              ))}
              <DropDownMenuSeparator />
              {imageTypes.map(({ value }) => (
                <DropDownMenuItem key={value} onClick={() => onFilter(value)}>
                  {value}
                </DropDownMenuItem>
              ))}
            </DropDownMenu>
          )}
        </div>
        <MenuButton
          active={menu === 'layout'}
          title="Change layout"
          onClick={() => toggle('layout')}
        >
          <IconDotsVertical size={24} />
        </MenuButton>
        {menu === 'layout' && (
          <DropDownMenu handleClose={() => close('layout')}>
            <DropDownMenuItem onClick={() => onLayout('grid')}>
              Square Grid
            </DropDownMenuItem>
            <DropDownMenuItem onClick={() => onLayout('layout')}>
              Dynamic Layout
            </DropDownMenuItem>
            <DropDownMenuSeparator />
            <DropDownMenuItem onClick={() => onSort('new')}>
              Sort by Newest
            </DropDownMenuItem>
            <DropDownMenuItem onClick={() => onSort('old')}>
              Sort by Oldest
            </DropDownMenuItem>
          </DropDownMenu>
        )}
      </div>
    </div>
  )
}
