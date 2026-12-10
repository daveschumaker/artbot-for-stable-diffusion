import { useRouter } from 'next/navigation'
import useComponentState from 'app/_hooks/useComponentState'
import MenuButton from 'app/_components/MenuButton'
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react'
import DropDownMenu, {
  DropDownMenuSeparator
} from 'app/_components/DropDownMenu/dropDownMenu'
import DropDownMenuItem from 'app/_components/DropDownMenuItem'

const InfoPageMenuButton = ({ title = '' }) => {
  const router = useRouter()
  const [componentState, setComponentState] = useComponentState({
    showOptionsMenu: false
  })

  return (
    <>
      <MenuButton
        active={componentState.showOptionsMenu}
        title="View model details"
        onClick={() => {
          if (componentState.showOptionsMenu) {
            setComponentState({
              showOptionsMenu: false
            })
          } else {
            setComponentState({
              showOptionsMenu: true
            })
          }
        }}
      >
        <div className="flex flex-row gap-1 pr-2">
          {componentState.showOptionsMenu ? (
            <IconChevronDown />
          ) : (
            <IconChevronRight />
          )}
          {title}
        </div>
      </MenuButton>
      {componentState.showOptionsMenu && (
        <DropDownMenu
          handleClose={() => {
            setComponentState({
              showOptionsMenu: false
            })
          }}
        >
          <DropDownMenuItem
            onClick={() => {
              router.push(`/info/models`)
            }}
          >
            All models
          </DropDownMenuItem>
          <DropDownMenuItem
            onClick={() => {
              router.push(`/info/models?show=favorite-models`)
            }}
          >
            Favorite models
          </DropDownMenuItem>
          <DropDownMenuItem
            onClick={() => {
              router.push(`/info/models/updates`)
            }}
          >
            Model updates
          </DropDownMenuItem>
          <DropDownMenuSeparator />
          <DropDownMenuItem
            onClick={() => {
              router.push(`/info/workers`)
            }}
          >
            All workers
          </DropDownMenuItem>
        </DropDownMenu>
      )}
    </>
  )
}

export default InfoPageMenuButton
